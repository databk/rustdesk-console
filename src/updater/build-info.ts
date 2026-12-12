import { readFileSync } from 'node:fs';
import { resolveAssetPath } from '../common/utils/runtime-paths';
import { STABLE_VERSION } from './manifest';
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
    const baseVersion = metadata.version.replace(/(?:_pre\d+|-.+)$/, '');
    if (
      STABLE_VERSION.test(baseVersion) &&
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
