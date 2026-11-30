import assert from 'node:assert/strict';
import { test } from 'node:test';
import { injectSeaElf } from './inject-sea-elf.mjs';

const fuse = Buffer.from('NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2:0');
const ph = (type, flags, offset, address, fileSize, memorySize, alignment) => {
  const b = Buffer.alloc(56);
  b.writeUInt32LE(type);
  b.writeUInt32LE(flags, 4);
  [offset, address, address, fileSize, memorySize, alignment].forEach((n, i) =>
    b.writeBigUInt64LE(BigInt(n), 8 + i * 8),
  );
  return b;
};
function fixture(machine = 183, base = 0) {
  const b = Buffer.alloc(8192, 0xa5);
  Buffer.from([127, 69, 76, 70, 2, 1, 1]).copy(b);
  b.writeUInt16LE(base ? 2 : 3, 16);
  b.writeUInt16LE(machine, 18);
  b.writeBigUInt64LE(64n, 32);
  b.writeUInt16LE(56, 54);
  b.writeUInt16LE(3, 56);
  ph(6, 4, 64, base + 64, 168, 168, 8).copy(b, 64);
  ph(1, 5, 0, base, 4096, 4096, 4096).copy(b, 120);
  // Large BSS exercises the gap that must stay zero-initialized and unmapped
  // by the added payload. File/virtual offsets must also work for ET_EXEC.
  ph(1, 6, 4096, base + 8192, 4096, 100000, 4096).copy(b, 176);
  fuse.copy(b, 512);
  return b;
}

for (const [machine, base] of [
  [183, 0],
  [62, 0x400000],
]) {
  test(`ELF ${machine}: preserves original code/data and maps a read-only SEA note`, () => {
    const original = fixture(machine, base);
    const snapshot = Buffer.from(original);
    const blob = Buffer.from('test SEA payload');
    const output = injectSeaElf(original, blob);
    assert.deepEqual(original, snapshot, 'input must remain untouched');
    const table = Number(output.readBigUInt64LE(32));
    assert.equal(output.readUInt16LE(56), 5);
    assert.equal(table % 65536, 0);
    assert(table >= 108192, 'new mapping must follow the full BSS');
    assert.deepEqual(
      output.subarray(table + 56, table + 168),
      original.subarray(120, 232),
    );
    const mapped = table + 168;
    assert.equal(output.readUInt32LE(mapped), 1);
    assert.equal(
      output.readUInt32LE(mapped + 4),
      4,
      'payload must not be writable or executable',
    );
    assert.equal(Number(output.readBigUInt64LE(mapped + 16)), base + table);
    const noteHeader = table + 224;
    assert.equal(output.readUInt32LE(noteHeader), 4);
    const note = Number(output.readBigUInt64LE(noteHeader + 8));
    assert.equal(Number(output.readBigUInt64LE(table + 16)), base + table);
    assert.equal(output.readUInt32LE(note), 14);
    assert.equal(output.readUInt32LE(note + 4), blob.length);
    assert.equal(
      output.toString('utf8', note + 12, note + 26),
      'NODE_SEA_BLOB\0',
    );
    assert.deepEqual(output.subarray(note + 28, note + 28 + blob.length), blob);
    const restored = Buffer.from(output.subarray(0, original.length));
    original.copy(restored, 32, 32, 40);
    original.copy(restored, 56, 56, 58);
    restored[512 + fuse.length - 1] = 48;
    assert.deepEqual(
      restored,
      original,
      'all original symbol, relocation, code and data bytes must survive',
    );
    assert.throws(() => injectSeaElf(output, blob), /unused Node SEA fuse/);
  });
}

test('refuses incompatible or malformed ELF input before producing an executable', () => {
  for (const mutate of [
    (b) => {
      b[4] = 1;
    },
    (b) => {
      b[5] = 2;
    },
    (b) => {
      b.writeUInt16LE(40, 18);
    },
    (b) => {
      b.writeBigUInt64LE(4090n, 32);
    },
    (b) => {
      b.writeUInt32LE(0, 64);
    },
    (b) => {
      b.writeBigUInt64LE(1n, 176 + 40);
    },
    (b) => {
      b.writeBigUInt64LE(4097n, 120 + 48);
    },
    (b) => {
      b[512] = 0;
    },
    (b) => {
      // Base address 4K-aligned (0x401000) but not 64K-aligned violates p_offset == p_vaddr (mod 65536)
      b.writeUInt16LE(2, 16);
      ph(6, 4, 64, 0x401000 + 64, 168, 168, 8).copy(b, 64);
      ph(1, 5, 0, 0x401000, 4096, 4096, 4096).copy(b, 120);
      ph(1, 6, 4096, 0x401000 + 8192, 4096, 100000, 4096).copy(b, 176);
    },
    (b) => {
      // Exceeds Linux 4K-page binfmt_elf program header table limit (4096 bytes)
      b.writeUInt16LE(72, 56);
    },
  ]) {
    const input = fixture();
    mutate(input);
    assert.throws(() => injectSeaElf(input, Buffer.from('blob')));
  }
  assert.throws(() => injectSeaElf(Buffer.alloc(2), Buffer.from('blob')));
  assert.throws(() => injectSeaElf(fixture(), Buffer.alloc(0)));
});
