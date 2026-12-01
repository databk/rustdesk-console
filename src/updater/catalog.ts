import { Component, OFFICIAL_REPOSITORIES, ReleaseManifest } from './contracts';
import {
  OfficialRelease,
  compareVersions,
  isStableRelease,
  validateManifest,
} from './manifest';
import { assert, UpdateError } from './errors';
export type FetchBytes = (url: string, limit?: number) => Promise<Buffer>;

const POSITIVE_TTL_MS = 60_000;
const NEGATIVE_TTL_MS = 30_000;
const sharedLatest = new Map<
  Component,
  { expiresAt: number; value?: ReleaseManifest; error?: unknown }
>();
const sharedInflight = new Map<Component, Promise<ReleaseManifest>>();

export function clearCatalogCache(): void {
  sharedLatest.clear();
  sharedInflight.clear();
}

/** 每次跳转重新核实域名；没有客户端可配置的来源替换。 */
export const officialFetch: FetchBytes = async (
  url,
  limit = 2 * 1024 * 1024,
) => {
  for (let redirect = 0; redirect <= 5; redirect++) {
    const parsed = new URL(url);
    assert(
      parsed.protocol === 'https:' &&
        !parsed.username &&
        !parsed.password &&
        !parsed.port &&
        [
          'api.github.com',
          'github.com',
          'release-assets.githubusercontent.com',
          'objects.githubusercontent.com',
        ].includes(parsed.hostname),
      'UNTRUSTED_SOURCE',
      'The release redirected outside the official source allowlist.',
    );
    try {
      const headers: Record<string, string> = {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'rustdesk-console-updater/1',
      };
      const githubToken = process.env.GITHUB_TOKEN?.trim();
      if (parsed.hostname === 'api.github.com' && githubToken) {
        headers.Authorization = `Bearer ${githubToken}`;
      }
      const response = await fetch(url, {
        redirect: 'manual',
        signal: AbortSignal.timeout(
          limit <= 4 * 1024 * 1024
            ? 15_000
            : Math.max(120_000, Math.ceil(limit / (256 * 1024)) * 1000),
        ),
        headers,
      });
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const location = response.headers.get('location');
        assert(
          location,
          'UNTRUSTED_SOURCE',
          'The release redirect is invalid.',
        );
        url = new URL(location, url).href;
        await response.body?.cancel();
        continue;
      }
      if (response.status === 404)
        throw new UpdateError(
          'RELEASE_UNAVAILABLE',
          'The official release or required manifest is unavailable.',
        );
      if (
        response.status === 429 ||
        (response.status === 403 &&
          response.headers.get('x-ratelimit-remaining') === '0')
      )
        throw new UpdateError(
          'RELEASE_CATALOG_RATE_LIMITED',
          'GitHub API rate limit reached; wait briefly and retry.',
        );
      assert(
        response.ok,
        'RELEASE_CATALOG_UNAVAILABLE',
        'The official release catalog is temporarily unavailable.',
      );
      assert(
        Number(response.headers.get('content-length') ?? 0) <= limit,
        'ARTIFACT_TOO_LARGE',
        'The official artifact exceeds the supported size.',
      );
      const chunks: Buffer[] = [];
      let size = 0;
      assert(
        response.body,
        'RELEASE_CATALOG_UNAVAILABLE',
        'The release response is empty.',
      );
      for await (const chunk of response.body) {
        size += chunk.length;
        assert(
          size <= limit,
          'ARTIFACT_TOO_LARGE',
          'The official artifact exceeds the supported size.',
        );
        chunks.push(Buffer.from(chunk));
      }
      return Buffer.concat(chunks);
    } catch (error) {
      if (error instanceof UpdateError) throw error;
      throw new UpdateError(
        'RELEASE_CATALOG_NETWORK_ERROR',
        'Could not reach GitHub Releases. Check outbound HTTPS connectivity.',
      );
    }
  }
  throw new UpdateError(
    'UNTRUSTED_SOURCE',
    'The release redirected too many times.',
  );
};
export interface Catalog {
  latest(component: Component): Promise<ReleaseManifest>;
  exact(component: Component, releaseId: number): Promise<ReleaseManifest>;
}
export class OfficialCatalog implements Catalog {
  private readonly useSharedCache: boolean;
  constructor(private readonly download: FetchBytes = officialFetch) {
    this.useSharedCache = download === officialFetch;
  }
  private async json<T>(url: string): Promise<T> {
    return JSON.parse((await this.download(url)).toString('utf8')) as T;
  }
  async latest(component: Component): Promise<ReleaseManifest> {
    if (this.useSharedCache) {
      const cached = sharedLatest.get(component);
      if (cached && cached.expiresAt > Date.now()) {
        if (cached.value) return structuredClone(cached.value);
        throw cached.error;
      }
      const inflight = sharedInflight.get(component);
      if (inflight) {
        return structuredClone(await inflight);
      }
    }
    const task = this.fetchLatest(component);
    if (this.useSharedCache) {
      sharedInflight.set(component, task);
    }
    try {
      const manifest = await task;
      if (this.useSharedCache) {
        sharedLatest.set(component, {
          expiresAt: Date.now() + POSITIVE_TTL_MS,
          value: structuredClone(manifest),
        });
      }
      return manifest;
    } catch (error) {
      if (this.useSharedCache) {
        sharedLatest.set(component, {
          expiresAt: Date.now() + NEGATIVE_TTL_MS,
          error,
        });
      }
      throw error;
    } finally {
      if (this.useSharedCache) {
        sharedInflight.delete(component);
      }
    }
  }
  private async fetchLatest(component: Component): Promise<ReleaseManifest> {
    const releases: OfficialRelease[] = [];
    for (let page = 1; page <= 10; page++) {
      const batch = await this.json<OfficialRelease[]>(
        `https://api.github.com/repos/${OFFICIAL_REPOSITORIES[component]}/releases?per_page=100&page=${page}`,
      );
      assert(
        Array.isArray(batch),
        'RELEASE_CATALOG_UNAVAILABLE',
        'The official release catalog is invalid.',
      );
      releases.push(...batch.filter(isStableRelease));
      if (batch.length < 100) break;
      assert(
        page < 10,
        'RELEASE_CATALOG_LIMIT',
        'The release catalog requires a newer updater.',
      );
    }
    releases.sort((a, b) =>
      compareVersions(
        b.tag_name.replace(/^v/, ''),
        a.tag_name.replace(/^v/, ''),
      ),
    );
    assert(
      releases.length,
      'RELEASE_UNAVAILABLE',
      'No official stable release is available.',
    );
    return this.read(component, releases[0]);
  }
  async exact(
    component: Component,
    releaseId: number,
  ): Promise<ReleaseManifest> {
    assert(
      Number.isSafeInteger(releaseId) && releaseId > 0,
      'INVALID_MANIFEST',
      'The release identity is invalid.',
    );
    const release = await this.json<OfficialRelease>(
      `https://api.github.com/repos/${OFFICIAL_REPOSITORIES[component]}/releases/${releaseId}`,
    );
    return this.read(component, release);
  }
  private async read(
    component: Component,
    release: OfficialRelease,
  ): Promise<ReleaseManifest> {
    assert(
      isStableRelease(release),
      'NON_STABLE_RELEASE',
      'Only official stable releases may be installed.',
    );
    const asset = release.assets?.find(
      (asset) => asset.name === 'update-manifest.json',
    );
    const expected = `https://github.com/${OFFICIAL_REPOSITORIES[component]}/releases/download/${release.tag_name}/update-manifest.json`;
    assert(
      asset?.browser_download_url === expected,
      'MANIFEST_PENDING',
      'The latest official release is not yet ready for automatic updating.',
    );
    const [manifest, commit] = await Promise.all([
      this.json<unknown>(expected),
      this.json<{ sha: string }>(
        `https://api.github.com/repos/${OFFICIAL_REPOSITORIES[component]}/commits/${encodeURIComponent(release.tag_name)}`,
      ),
    ]);
    return validateManifest(manifest, component, release, commit.sha);
  }
}
