import { readFileSync } from 'node:fs';
import { resolveAssetPath } from '../common/utils/runtime-paths';
export function readBuildInfo(): {
  version: string;
  sourceCommit: string;
  ready: boolean;
} {
  try {
    const metadata = JSON.parse(
      readFileSync(
        resolveAssetPath(
          __dirname,
          '../../release-metadata.json',
          'release-metadata.json',
        ),
        'utf8',
      ),
    ) as { version: string; sourceCommit: string };
    if (
      /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:_pre\d+|-.+)?$/.test(
        metadata.version,
      ) &&
      /^[a-f0-9]{40}$/.test(metadata.sourceCommit)
    )
      return {
        version: metadata.version,
        sourceCommit: metadata.sourceCommit,
        ready: true,
      };
  } catch {
    /* Missing metadata cannot establish a release identity. */
  }
  return { version: 'unknown', sourceCommit: 'unknown', ready: false };
}
