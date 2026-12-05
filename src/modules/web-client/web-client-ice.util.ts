export interface IceServerConfig {
  urls: string;
  username?: string;
  credential?: string;
}

export const MAX_ICE_SERVERS = 16;

const ICE_LIMITS = {
  count: MAX_ICE_SERVERS,
  urls: 512,
  host: 253,
  credential: 256,
};

const VALID_PORT = /^[1-9][0-9]{0,4}$/;
const DNS_LABEL = /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/;
const IPV4_OCTET = /^(?:0|[1-9][0-9]{0,2})$/;

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function isValidPort(port: string): boolean {
  return VALID_PORT.test(port) && Number(port) <= 65535;
}

function isValidIpv4(host: string): boolean {
  const parts = host.split('.');
  if (parts.length !== 4) return false;
  return parts.every((part) => IPV4_OCTET.test(part) && Number(part) <= 255);
}

function isValidDnsHost(host: string): boolean {
  if (!host || host.length > ICE_LIMITS.host) return false;
  const normalized = host.endsWith('.') ? host.slice(0, -1) : host;
  if (!normalized || normalized.endsWith('.')) return false;
  if (/^[0-9.]+$/.test(normalized)) {
    return !host.endsWith('.') && isValidIpv4(normalized);
  }
  const labels = normalized.split('.');
  return labels.every((label) => DNS_LABEL.test(label));
}

function isValidIpv6(address: string): boolean {
  if (!address.includes(':') || !/^[0-9a-fA-F:.]+$/.test(address)) return false;
  try {
    const parsed = new URL(`http://[${address}]`);
    return parsed.hostname.startsWith('[') && parsed.hostname.endsWith(']');
  } catch {
    return false;
  }
}

function isValidIceAuthority(authority: string): boolean {
  if (!authority || /[\s/\\@#?]/.test(authority) || hasControlChar(authority)) {
    return false;
  }
  if (authority.startsWith('[')) {
    const match = /^\[([^\]]+)\](?::(.*))?$/.exec(authority);
    if (!match) return false;
    const [, ipv6, port] = match;
    if (!isValidIpv6(ipv6)) return false;
    return port === undefined || isValidPort(port);
  }
  if (authority.includes('[') || authority.includes(']')) return false;
  const colonIndex = authority.indexOf(':');
  if (colonIndex === -1) {
    return isValidDnsHost(authority);
  }
  // Reject multiple colons (unbracketed IPv6 or malformed host:port:extra).
  if (authority.indexOf(':', colonIndex + 1) !== -1) return false;
  const host = authority.slice(0, colonIndex);
  const port = authority.slice(colonIndex + 1);
  return isValidDnsHost(host) && isValidPort(port);
}

/**
 * Validates an ICE server URL strictly against RFC 7064 / RFC 7065 and
 * browser RTCPeerConnection URL parsing rules (scheme, host/IPv4/IPv6,
 * optional port 1-65535, no path/userinfo, and ?transport=udp|tcp on TURN only).
 */
export function isValidIceServerUrl(urls: string): boolean {
  if (
    typeof urls !== 'string' ||
    !urls ||
    urls.length > ICE_LIMITS.urls ||
    hasControlChar(urls)
  ) {
    return false;
  }
  // Reject stuns: because Chromium throws SyntaxError in RTCPeerConnection
  // construction (and Firefox ignores it). Only stun:, turn:, turns: are valid.
  const match = /^(stun|turn|turns):(.*)$/.exec(urls);
  if (!match) return false;
  const [, scheme, rest] = match;
  if (!rest || rest.startsWith('//')) return false;
  const isTurn = scheme === 'turn' || scheme === 'turns';
  const queryIndex = rest.indexOf('?');
  if (queryIndex !== -1) {
    if (!isTurn) return false;
    const query = rest.slice(queryIndex + 1);
    if (query !== 'transport=udp' && query !== 'transport=tcp') return false;
    return isValidIceAuthority(rest.slice(0, queryIndex));
  }
  return isValidIceAuthority(rest);
}

export interface IceServersResolution {
  valid: boolean;
  servers: IceServerConfig[];
  canonicalText: string;
}

/**
 * Parse and validate newline-separated ICE server entries:
 * - `stun:host[:port]` (1 token, no credentials; `stuns:` is rejected for browser parity)
 * - `turn:host[:port][?transport=udp|tcp] username credential` or `turns:...` (3 tokens;
 *   browsers require both username and credential for TURN/TURNS entries).
 * Blank text is valid and means browsers fall back to built-in public STUN.
 */
export function parseAndValidateIceServers(
  raw: string | undefined,
): IceServersResolution {
  if (raw === undefined || raw === '') {
    return { valid: true, servers: [], canonicalText: '' };
  }
  if (typeof raw !== 'string') {
    return { valid: false, servers: [], canonicalText: '' };
  }
  const lines = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines.length === 0) {
    return { valid: true, servers: [], canonicalText: '' };
  }
  if (lines.length > ICE_LIMITS.count) {
    return { valid: false, servers: [], canonicalText: '' };
  }
  const servers: IceServerConfig[] = [];
  for (const line of lines) {
    const tokens = line.split(/\s+/);
    if (tokens.length !== 1 && tokens.length !== 3) {
      return { valid: false, servers: [], canonicalText: '' };
    }
    const [urls, username, credential] = tokens;
    if (!urls || !isValidIceServerUrl(urls)) {
      return { valid: false, servers: [], canonicalText: '' };
    }
    const isTurn = urls.startsWith('turn:') || urls.startsWith('turns:');
    if (isTurn) {
      // Browser RTCPeerConnection rejects TURN/TURNS without both username & credential.
      if (
        tokens.length !== 3 ||
        !username ||
        username.length > ICE_LIMITS.credential ||
        hasControlChar(username) ||
        !credential ||
        credential.length > ICE_LIMITS.credential ||
        hasControlChar(credential)
      ) {
        return { valid: false, servers: [], canonicalText: '' };
      }
    } else if (tokens.length !== 1) {
      return { valid: false, servers: [], canonicalText: '' };
    }
    servers.push({
      urls,
      ...(username !== undefined ? { username } : {}),
      ...(credential !== undefined ? { credential } : {}),
    });
  }
  const canonicalText = servers
    .map((server) =>
      [server.urls, server.username ?? '', server.credential ?? '']
        .filter((value) => value.length > 0)
        .join(' '),
    )
    .join('\n');
  return { valid: true, servers, canonicalText };
}
