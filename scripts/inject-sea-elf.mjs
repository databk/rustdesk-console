import assert from 'node:assert/strict';

const PT_LOAD = 1;
const PT_NOTE = 4;
const PT_PHDR = 6;
const PF_R = 4;
const HEADER_SIZE = 56;
const FUSE = Buffer.from('NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2:0');
const align = (value, boundary) => Math.ceil(value / boundary) * boundary;

function uint64(buffer, offset) {
  const value = Number(buffer.readBigUInt64LE(offset));
  assert(Number.isSafeInteger(value), 'Unsupported ELF integer range');
  return value;
}

/**
 * Append a mapped SEA note without rewriting dynamic symbols or hash tables.
 * postject can corrupt those tables on Linux ARM64 (nodejs/node#61483).
 * Only the ELF header's program-table location/count and the SEA fuse change
 * within the original file. The relocated table and note share a read-only
 * segment; existing load addresses, permissions and sections remain intact.
 */
export function injectSeaElf(executable, blob) {
  assert(
    executable.length >= 64 &&
      executable.subarray(0, 7).equals(Buffer.from([127, 69, 76, 70, 2, 1, 1])),
    'Expected a little-endian ELF64 executable',
  );
  assert(
    [2, 3].includes(executable.readUInt16LE(16)),
    'Expected an ELF executable',
  );
  assert(
    [62, 183].includes(executable.readUInt16LE(18)),
    'Unsupported ELF machine',
  );
  assert(blob.length > 0 && blob.length <= 0x7fffffff, 'Invalid SEA blob size');
  const table = uint64(executable, 32);
  const entrySize = executable.readUInt16LE(54);
  const count = executable.readUInt16LE(56);
  assert(
    entrySize === HEADER_SIZE &&
      count > 0 &&
      (count + 2) * HEADER_SIZE <= 4096 &&
      table >= 64 &&
      table + count * HEADER_SIZE <= executable.length,
    'Invalid ELF program header table',
  );
  const headers = Array.from({ length: count }, (_, index) => {
    const at = table + index * HEADER_SIZE;
    return {
      type: executable.readUInt32LE(at),
      flags: executable.readUInt32LE(at + 4),
      offset: uint64(executable, at + 8),
      address: uint64(executable, at + 16),
      physical: uint64(executable, at + 24),
      fileSize: uint64(executable, at + 32),
      memorySize: uint64(executable, at + 40),
      alignment: uint64(executable, at + 48),
    };
  });
  const loads = headers.filter((header) => header.type === PT_LOAD);
  const phdrs = headers.filter((header) => header.type === PT_PHDR);
  assert(
    loads.length &&
      loads[0].offset === 0 &&
      loads[0].fileSize >= 64 &&
      phdrs.length === 1 &&
      headers.indexOf(phdrs[0]) < headers.indexOf(loads[0]),
    'Expected a mapped ELF header and one preceding PT_PHDR',
  );
  for (const [index, load] of loads.entries()) {
    assert(
      load.fileSize <= load.memorySize &&
        load.offset + load.fileSize <= executable.length &&
        Number.isSafeInteger(load.address + load.memorySize) &&
        (index === 0 || loads[index - 1].address <= load.address) &&
        (load.alignment <= 1 ||
          ((BigInt(load.alignment) & (BigInt(load.alignment) - 1n)) === 0n &&
            load.offset % load.alignment === load.address % load.alignment)),
      'Invalid ELF load segment',
    );
  }
  const fuseAt = executable.indexOf(FUSE);
  assert(
    fuseAt >= 0 && executable.indexOf(FUSE, fuseAt + 1) === -1,
    'Expected exactly one unused Node SEA fuse',
  );

  const alignment = Math.max(65536, ...loads.map((load) => load.alignment));
  const base = loads[0].address;
  assert(base % alignment === 0, 'Unaligned ELF base address');
  const memoryEnd = Math.max(
    ...loads.map((load) => load.address + load.memorySize),
  );
  // Keep the new PHDR at base + e_phoff, including for musl and QEMU loaders.
  // Account for BSS so the appended mapping never overlaps an existing segment.
  const offset = align(
    Math.max(executable.length, memoryEnd - base),
    alignment,
  );
  const address = base + offset;
  const tableSize = (count + 2) * HEADER_SIZE;
  const name = Buffer.from('NODE_SEA_BLOB\0');
  const noteSize = 12 + align(name.length, 4) + align(blob.length, 4);
  const segmentSize = tableSize + noteSize;
  assert(
    Number.isSafeInteger(address + segmentSize),
    'ELF address range overflow',
  );
  Object.assign(phdrs[0], {
    flags: PF_R,
    offset,
    address,
    physical: address,
    fileSize: tableSize,
    memorySize: tableSize,
    alignment: 8,
  });
  headers.push(
    {
      type: PT_LOAD,
      flags: PF_R,
      offset,
      address,
      physical: address,
      fileSize: segmentSize,
      memorySize: segmentSize,
      alignment,
    },
    {
      type: PT_NOTE,
      flags: PF_R,
      offset: offset + tableSize,
      address: address + tableSize,
      physical: address + tableSize,
      fileSize: noteSize,
      memorySize: noteSize,
      alignment: 4,
    },
  );
  const output = Buffer.alloc(offset + segmentSize);
  executable.copy(output);
  output.writeBigUInt64LE(BigInt(offset), 32);
  output.writeUInt16LE(headers.length, 56);
  output[fuseAt + FUSE.length - 1] = 49;
  for (const [index, header] of headers.entries()) {
    const at = offset + index * HEADER_SIZE;
    output.writeUInt32LE(header.type, at);
    output.writeUInt32LE(header.flags, at + 4);
    for (const [field, position] of [
      ['offset', 8],
      ['address', 16],
      ['physical', 24],
      ['fileSize', 32],
      ['memorySize', 40],
      ['alignment', 48],
    ]) {
      output.writeBigUInt64LE(BigInt(header[field]), at + position);
    }
  }
  const noteAt = offset + tableSize;
  output.writeUInt32LE(name.length, noteAt);
  output.writeUInt32LE(blob.length, noteAt + 4);
  output.writeUInt32LE(0, noteAt + 8);
  name.copy(output, noteAt + 12);
  blob.copy(output, noteAt + 12 + align(name.length, 4));
  return output;
}
