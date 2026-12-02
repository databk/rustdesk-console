import { createHash } from 'node:crypto';
import { Component, OFFICIAL_REPOSITORIES } from '../contracts';
import { assert, UpdateError } from '../errors';

const MAX_REGISTRY_RESPONSE_BYTES = 4 * 1024 * 1024;

export const DEFAULT_ACR_DOMAIN =
  'crpi-8wc5qc1w5xy96oh3.cn-hangzhou.personal.cr.aliyuncs.com';

export interface OfficialImageSource {
  registry: 'dockerhub' | 'ghcr' | 'acr';
  repository: string;
}

export type PlatformDigestResolver = (
  component: Component,
  indexSha256: string,
  arch: 'x64' | 'arm64',
) => Promise<string>;

async function cancelResponseBody(res: Response): Promise<void> {
  try {
    await res.body?.cancel();
  } catch {
    /* Best-effort body release; preserve the primary error. */
  }
}

async function readBoundedResponse(
  res: Response,
  maxBytes = MAX_REGISTRY_RESPONSE_BYTES,
): Promise<Buffer> {
  const length = Number(res.headers.get('content-length'));
  if (Number.isFinite(length) && length > maxBytes) {
    await cancelResponseBody(res);
    throw new UpdateError(
      'RELEASE_CATALOG_UNAVAILABLE',
      'Registry verification response exceeded size limit.',
    );
  }
  if (!res.body) {
    const buf = Buffer.from(await res.arrayBuffer());
    assert(
      buf.byteLength <= maxBytes,
      'RELEASE_CATALOG_UNAVAILABLE',
      'Registry verification response exceeded size limit.',
    );
    return buf;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new UpdateError(
        'RELEASE_CATALOG_UNAVAILABLE',
        'Registry verification response exceeded size limit.',
      );
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

/**
 * Parse a container's configured image string and verify it belongs to one of
 * the official registries (Docker Hub, GHCR, or Alibaba Cloud ACR).
 */
export function parseOfficialImage(
  imageRef: string,
  component: Component,
): OfficialImageSource | null {
  const trimmed = imageRef.trim();
  if (!trimmed || /[\s\0]/.test(trimmed)) return null;
  const withoutDigest = trimmed.split('@')[0];
  const lastSlash = withoutDigest.lastIndexOf('/');
  const lastColon = withoutDigest.lastIndexOf(':');
  const repoPath =
    lastColon > lastSlash ? withoutDigest.slice(0, lastColon) : withoutDigest;

  const officialRepo = OFFICIAL_REPOSITORIES[component];
  if (repoPath === officialRepo || repoPath === `docker.io/${officialRepo}`) {
    return { registry: 'dockerhub', repository: officialRepo };
  }
  if (repoPath === `ghcr.io/${officialRepo}`) {
    return { registry: 'ghcr', repository: `ghcr.io/${officialRepo}` };
  }
  const acrPrefix = `${DEFAULT_ACR_DOMAIN}/${officialRepo}`;
  if (repoPath === acrPrefix) {
    return { registry: 'acr', repository: acrPrefix };
  }
  return null;
}

export function usesLatestTag(imageRef: string): boolean {
  const trimmed = imageRef.trim();
  if (!trimmed || trimmed.includes('@')) return false;
  const lastSlash = trimmed.lastIndexOf('/');
  const lastColon = trimmed.lastIndexOf(':');
  if (lastColon <= lastSlash) return true;
  return trimmed.slice(lastColon + 1) === 'latest';
}

export function targetImageReference(
  source: OfficialImageSource,
  version: string,
): string {
  return `${source.repository}:${version}`;
}

export function buildPullPath(
  imageRefOrRepo: string,
  explicitTagOrDigest?: string,
): string {
  if (explicitTagOrDigest !== undefined) {
    return `/images/create?fromImage=${encodeURIComponent(imageRefOrRepo)}&tag=${encodeURIComponent(explicitTagOrDigest)}`;
  }
  const atIndex = imageRefOrRepo.indexOf('@');
  if (atIndex > 0) {
    const fromImage = imageRefOrRepo.slice(0, atIndex);
    const digest = imageRefOrRepo.slice(atIndex + 1);
    return `/images/create?fromImage=${encodeURIComponent(fromImage)}&tag=${encodeURIComponent(digest)}`;
  }
  const lastSlash = imageRefOrRepo.lastIndexOf('/');
  const lastColon = imageRefOrRepo.lastIndexOf(':');
  if (lastColon > lastSlash) {
    const fromImage = imageRefOrRepo.slice(0, lastColon);
    const tag = imageRefOrRepo.slice(lastColon + 1);
    return `/images/create?fromImage=${encodeURIComponent(fromImage)}&tag=${encodeURIComponent(tag)}`;
  }
  return `/images/create?fromImage=${encodeURIComponent(imageRefOrRepo)}&tag=latest`;
}

/**
 * Resolve the immutable per-platform OCI manifest SHA-256 from the GHCR
 * multi-arch index pinned in `update-manifest.json` (`indexSha256`), verifying
 * the SHA-256 of the index payload itself so ACR pulls remain cryptographically
 * bound to the official GitHub release even when `acrSha256` is absent.
 */
export const resolvePlatformDigestFromGhcrIndex: PlatformDigestResolver =
  async (component, indexSha256, arch) => {
    const repository = OFFICIAL_REPOSITORIES[component];
    const targetArch = arch === 'arm64' ? 'arm64' : 'amd64';
    let rawIndex: Buffer | undefined;
    let lastError: unknown;
    const isNonRetryableStatus = (status: number) =>
      status === 400 || status === 401 || status === 403 || status === 404;

    for (let attempt = 0; attempt < 3; attempt++) {
      let retryable = true;
      try {
        const tokenRes = await fetch(
          `https://ghcr.io/token?scope=repository:${repository}:pull`,
          {
            redirect: 'error',
            signal: AbortSignal.timeout(15_000),
          },
        );
        if (!tokenRes.ok) {
          retryable = !isNonRetryableStatus(tokenRes.status);
          await cancelResponseBody(tokenRes);
          throw new UpdateError(
            'RELEASE_CATALOG_UNAVAILABLE',
            'Could not obtain GHCR manifest verification token.',
          );
        }
        const tokenRaw = await readBoundedResponse(tokenRes);
        const tokenJson = JSON.parse(tokenRaw.toString('utf8')) as {
          token?: string;
        };
        assert(
          typeof tokenJson.token === 'string' && tokenJson.token.length > 0,
          'RELEASE_CATALOG_UNAVAILABLE',
          'GHCR manifest verification token was empty.',
        );

        const indexRes = await fetch(
          `https://ghcr.io/v2/${repository}/manifests/sha256:${indexSha256}`,
          {
            redirect: 'error',
            signal: AbortSignal.timeout(15_000),
            headers: {
              Authorization: `Bearer ${tokenJson.token}`,
              Accept:
                'application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.list.v2+json',
            },
          },
        );
        if (!indexRes.ok) {
          retryable = !isNonRetryableStatus(indexRes.status);
          await cancelResponseBody(indexRes);
          throw new UpdateError(
            'RELEASE_CATALOG_UNAVAILABLE',
            'Could not fetch the official OCI index descriptor for digest verification.',
          );
        }
        rawIndex = await readBoundedResponse(indexRes);
        break;
      } catch (error) {
        lastError = error;
        if (!retryable || attempt === 2) break;
        await new Promise((resolveSleep) => setTimeout(resolveSleep, 1_000));
      }
    }
    if (!rawIndex) {
      if (lastError instanceof UpdateError) throw lastError;
      throw new UpdateError(
        'RELEASE_CATALOG_NETWORK_ERROR',
        'Could not verify the ACR platform digest against GHCR.',
      );
    }

    const actualIndexHash = createHash('sha256').update(rawIndex).digest('hex');
    assert(
      actualIndexHash === indexSha256,
      'ARTIFACT_DIGEST_MISMATCH',
      'The GHCR OCI index payload did not match the release manifest digest.',
    );

    const parsed = JSON.parse(rawIndex.toString('utf8')) as {
      manifests?: {
        digest?: string;
        platform?: { os?: string; architecture?: string; variant?: string };
      }[];
    };
    assert(
      Array.isArray(parsed.manifests),
      'ARTIFACT_DIGEST_MISMATCH',
      'The GHCR payload is not a multi-architecture OCI image index.',
    );
    const validForArch = parsed.manifests.filter(
      (entry) =>
        entry.platform?.os === 'linux' &&
        entry.platform?.architecture === targetArch &&
        typeof entry.digest === 'string' &&
        /^sha256:[a-f0-9]{64}$/.test(entry.digest),
    );
    const matched =
      (targetArch === 'arm64'
        ? validForArch.find(
            (entry) =>
              !entry.platform?.variant || entry.platform.variant === 'v8',
          )
        : validForArch.find((entry) => !entry.platform?.variant)) ??
      validForArch[0];
    assert(
      matched?.digest,
      'ARTIFACT_DIGEST_MISMATCH',
      'The official OCI index did not contain a digest for this Linux architecture.',
    );
    return matched.digest.slice(7);
  };
