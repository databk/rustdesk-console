// 字段来自官方 vendor/rustdesk-protocol/rendezvous.proto；只解析绑定授权所需的明文握手。
// 不采用 protobuf 的重复字段“最后一个胜出”规则，避免网关与原生服务解释不同。
type WireValue = number | Buffer;
type Field = { wire: 0 | 2; max?: number };
type Schema = Readonly<Record<number, Field>>;

const MAX_HANDSHAKE_BYTES = 16 * 1024;
const textDecoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

function invalid(): never {
  throw new Error('Invalid web client handshake');
}

function readVarint(bytes: Buffer, cursor: { offset: number }): number {
  let value = 0;
  for (let i = 0; i < 5; i++) {
    if (cursor.offset >= bytes.length) return invalid();
    const byte = bytes[cursor.offset++];
    if (i === 4 && byte > 15) return invalid();
    value += (byte & 127) * 2 ** (7 * i);
    if (!(byte & 128)) {
      if (i && byte === 0) return invalid();
      return value;
    }
  }
  return invalid();
}

function fields(bytes: Buffer, schema: Schema): Map<number, WireValue> {
  if (bytes.length > MAX_HANDSHAKE_BYTES) return invalid();
  const values = new Map<number, WireValue>();
  const cursor = { offset: 0 };
  while (cursor.offset < bytes.length) {
    const tag = readVarint(bytes, cursor);
    const field = Math.floor(tag / 8);
    const definition = schema[field];
    if (!definition || tag % 8 !== definition.wire || values.has(field))
      return invalid();
    if (definition.wire === 0) {
      const value = readVarint(bytes, cursor);
      if (definition.max !== undefined && value > definition.max)
        return invalid();
      values.set(field, value);
    } else {
      const length = readVarint(bytes, cursor);
      if (
        length > (definition.max ?? MAX_HANDSHAKE_BYTES) ||
        length > bytes.length - cursor.offset
      )
        return invalid();
      values.set(field, bytes.subarray(cursor.offset, cursor.offset + length));
      cursor.offset += length;
    }
  }
  return values;
}

function string(values: Map<number, WireValue>, field: number): string {
  const value = values.get(field);
  if (value === undefined) return '';
  if (!Buffer.isBuffer(value)) return invalid();
  return textDecoder.decode(value);
}

function number(values: Map<number, WireValue>, field: number): number {
  const value = values.get(field) ?? 0;
  if (typeof value !== 'number') return invalid();
  return value;
}

function envelope(bytes: Buffer, allowed: number[]): [number, Buffer] {
  const schema = Object.fromEntries(
    allowed.map((field) => [field, { wire: 2 }]),
  ) as Schema;
  const values = fields(bytes, schema);
  if (values.size !== 1) return invalid();
  const [field, value] = [...values.entries()][0];
  if (!Buffer.isBuffer(value)) return invalid();
  return [field, value];
}

export interface ProtocolBinding {
  targetId: string;
  kind: 'desktop' | 'camera' | 'file';
  serverPublicKey: string;
  relayUuid?: string;
  webrtcEnabled?: boolean;
}

function expectedConnType(kind: ProtocolBinding['kind']): number {
  if (kind === 'file') return 1;
  if (kind === 'camera') return 4;
  return 0;
}

const MAX_SDP_BYTES = 12 * 1024;
const MAX_ICE_CANDIDATE_BYTES = 2048;

export interface PunchHoleValidationResult {
  hasWebRtcOffer: boolean;
}

export function validatePunchHoleRequest(
  bytes: Buffer,
  binding: ProtocolBinding,
): PunchHoleValidationResult {
  const [, body] = envelope(bytes, [8]);
  // DEFAULT_CONN=0，FILE_TRANSFER=1，VIEW_CAMERA=4；PORT_FORWARD=2、RDP=3、TERMINAL=5 始终拒绝。
  // field 12 = webrtc_sdp_offer（仅当管理员开启 webrtcEnabled 时对桌面会话允许；文件与摄像头始终走受控中继）。
  const allowWebRtc = Boolean(
    binding.webrtcEnabled && binding.kind === 'desktop',
  );
  const schema: Record<number, Field> = {
    1: { wire: 2, max: 256 },
    2: { wire: 0, max: 2 },
    3: { wire: 2, max: 128 },
    4: { wire: 0, max: 4 },
    6: { wire: 2, max: 64 },
    8: { wire: 0, max: 1 },
  };
  if (allowWebRtc) {
    schema[12] = { wire: 2, max: MAX_SDP_BYTES };
  }
  const values = fields(body, schema);
  if (
    string(values, 1) !== binding.targetId ||
    string(values, 3) !== binding.serverPublicKey ||
    number(values, 4) !== expectedConnType(binding.kind) ||
    number(values, 8) !== 1
  )
    return invalid();
  string(values, 6);
  const sdpOffer = allowWebRtc ? string(values, 12) : '';
  return { hasWebRtcOffer: sdpOffer.length > 0 };
}

export function validateRequestRelay(
  bytes: Buffer,
  binding: ProtocolBinding,
): void {
  const [, body] = envelope(bytes, [18]);
  const values = fields(body, {
    1: { wire: 2, max: 256 },
    2: { wire: 2, max: 36 },
    6: { wire: 2, max: 128 },
    7: { wire: 0, max: 4 },
  });
  if (
    !binding.relayUuid ||
    string(values, 1) !== binding.targetId ||
    string(values, 2) !== binding.relayUuid ||
    string(values, 6) !== binding.serverPublicKey ||
    number(values, 7) !== expectedConnType(binding.kind)
  )
    return invalid();
}

export type RendezvousReply =
  | { refused: true }
  | { refused: false; relayUuid: string; hasWebRtcAnswer: boolean };

export function readRendezvousReply(
  bytes: Buffer,
  webrtcEnabled = false,
): RendezvousReply {
  const [field, body] = envelope(bytes, [11, 19]);
  if (field === 11) {
    // 仅保留原生的离线/拒绝答复；直连成功或其它传输不适用于此网关。
    const values = fields(body, {
      3: { wire: 0, max: 4 },
      4: { wire: 2, max: 2048 },
      7: { wire: 2, max: 256 },
      8: { wire: 0 },
    });
    if (![0, 2, 3, 4].includes(number(values, 3))) return invalid();
    string(values, 4);
    string(values, 7);
    return { refused: true };
  }
  const relaySchema: Record<number, Field> = {
    1: { wire: 2, max: 128 },
    2: { wire: 2, max: 36 },
    3: { wire: 2, max: 2048 },
    4: { wire: 2, max: 256 },
    5: { wire: 2, max: 4096 },
    6: { wire: 2, max: 256 },
    7: { wire: 2, max: 64 },
    9: { wire: 0 },
    10: { wire: 2, max: 128 },
    11: { wire: 0, max: 65535 },
  };
  if (webrtcEnabled) {
    relaySchema[12] = { wire: 2, max: MAX_SDP_BYTES };
  }
  const values = fields(body, relaySchema);
  if (values.has(4) && values.has(5)) return invalid();
  for (const field of [3, 4, 6, 7]) string(values, field);
  if (string(values, 6)) return { refused: true };
  const relayUuid = string(values, 2);
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      relayUuid,
    )
  )
    return invalid();
  const sdpAnswer = webrtcEnabled ? string(values, 12) : '';
  return {
    refused: false,
    relayUuid,
    hasWebRtcAnswer: sdpAnswer.length > 0,
  };
}

/**
 * Fast check for whether a RendezvousMessage buffer wraps field 29 (IceCandidate).
 * Callers must still pass the buffer to `validateIceCandidate` before forwarding.
 */
export function isIceCandidateEnvelope(bytes: Buffer): boolean {
  try {
    envelope(bytes, [29]);
    return true;
  } catch {
    return false;
  }
}

/**
 * Validates a trickle IceCandidate RendezvousMessage (envelope field 29).
 * Only permitted during an active WebRTC signaling handshake.
 */
export function validateIceCandidate(
  bytes: Buffer,
  binding: ProtocolBinding,
  direction: 'browser' | 'upstream',
): void {
  if (!binding.webrtcEnabled || binding.kind !== 'desktop') return invalid();
  const [, body] = envelope(bytes, [29]);
  const schema: Schema =
    direction === 'browser'
      ? {
          1: { wire: 2, max: 256 },
          3: { wire: 2, max: 256 },
          4: { wire: 2, max: MAX_ICE_CANDIDATE_BYTES },
        }
      : {
          1: { wire: 2, max: 256 },
          2: { wire: 2, max: 128 },
          3: { wire: 2, max: 256 },
          4: { wire: 2, max: MAX_ICE_CANDIDATE_BYTES },
        };
  const values = fields(body, schema);
  const id = string(values, 1);
  if (direction === 'browser' && id && id !== binding.targetId)
    return invalid();
  string(values, 3);
  const candidate = string(values, 4);
  if (!candidate) return invalid();
}
