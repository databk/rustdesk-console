/**
 * Map database os field to standardized platform constant.
 *
 * Database `os` field format: `{distribution_id} / {long_os_version}`
 * Examples:
 *   - "windows / Windows 10 Pro - 10 (19045)"
 *   - "linux / Ubuntu 22.04"
 *   - "macos / macOS 14.0"
 *   - "android / Android 14"
 *
 * The `platform` field in API responses must be one of:
 *   "Windows" | "Linux" | "Mac OS" | "Android"
 */
export function mapOsToPlatform(os: string | null | undefined): string {
  if (!os) return '';

  // Extract distribution_id (part before " / ")
  const distributionId = os.includes(' / ')
    ? os.split(' / ')[0].toLowerCase().trim()
    : os.toLowerCase().trim();

  if (distributionId.includes('windows') || distributionId === 'win') {
    return 'Windows';
  }
  if (
    distributionId.includes('mac') ||
    distributionId.includes('darwin') ||
    distributionId === 'macos' ||
    distributionId === 'osx'
  ) {
    return 'Mac OS';
  }
  if (distributionId.includes('android')) {
    return 'Android';
  }
  if (distributionId.includes('linux')) {
    return 'Linux';
  }

  // Fallback: try matching against the full os string
  const osLower = os.toLowerCase();
  if (osLower.includes('windows')) return 'Windows';
  if (osLower.includes('mac') || osLower.includes('darwin')) return 'Mac OS';
  if (osLower.includes('android')) return 'Android';
  if (osLower.includes('linux')) return 'Linux';

  return '';
}

export const OS_FAMILIES = [
  'windows',
  'macos',
  'linux',
  'android',
  'ios',
] as const;

export type OsFamily = (typeof OS_FAMILIES)[number];

/**
 * Build a dialect-portable SQL predicate matching `sysinfos.os` against a
 * canonical OS family using the same precedence and token rules as the UI OS
 * icon classifier (`macos -> ios -> android -> windows -> linux`).
 *
 * Keeps legacy substring `os` query filtering intact while ensuring Darwin and
 * OS X devices match `macos`, Linux distros match `linux`, and `Darwin` never
 * false-matches `windows`.
 */
export function buildOsFamilyWhereSql(
  column: string,
  family: OsFamily,
): string {
  const col = `LOWER(${column})`;
  const isMacOs = `(${col} LIKE '%mac%' OR ${col} LIKE '%darwin%' OR ${col} LIKE '%osx%' OR ${col} LIKE '%os x%')`;
  const isIos = `(${col} = 'ios' OR ${col} LIKE 'ios %' OR ${col} LIKE 'ios/%' OR ${col} LIKE 'ios-%' OR ${col} LIKE 'ios!_%' ESCAPE '!' OR ${col} LIKE '% ios' OR ${col} LIKE '% ios %' OR ${col} LIKE '% ios/%' OR ${col} LIKE '% ios-%' OR ${col} LIKE '%/ios' OR ${col} LIKE '%/ios %' OR ${col} LIKE '%/ios/%' OR ${col} LIKE '%-ios' OR ${col} LIKE '%-ios %' OR ${col} LIKE '%iphone%' OR ${col} LIKE '%ipad%')`;
  const isAndroid = `(${col} LIKE '%android%')`;
  const isWindows = `(${col} LIKE '%windows%' OR ${col} LIKE 'win%' OR ${col} LIKE '% win%' OR ${col} LIKE '%/win%' OR ${col} LIKE '%-win%' OR ${col} LIKE '%!_win%' ESCAPE '!')`;
  const isLinux = `(${col} LIKE '%linux%' OR ${col} LIKE '%ubuntu%' OR ${col} LIKE '%debian%' OR ${col} LIKE '%centos%' OR ${col} LIKE '%fedora%' OR ${col} LIKE '%arch%' OR ${col} LIKE '%alpine%')`;

  switch (family) {
    case 'macos':
      return isMacOs;
    case 'ios':
      return `(NOT ${isMacOs} AND ${isIos})`;
    case 'android':
      return `(NOT ${isMacOs} AND NOT ${isIos} AND ${isAndroid})`;
    case 'windows':
      return `(NOT ${isMacOs} AND NOT ${isIos} AND NOT ${isAndroid} AND ${isWindows})`;
    case 'linux':
      return `(NOT ${isMacOs} AND NOT ${isIos} AND NOT ${isAndroid} AND NOT ${isWindows} AND ${isLinux})`;
    default: {
      const exhaustive: never = family;
      throw new Error(`Unsupported OS family: ${String(exhaustive)}`);
    }
  }
}
