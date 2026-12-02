import { request as httpRequest } from 'node:http';
import { Component } from '../contracts';
import { assert, UpdateError } from '../errors';
import {
  API_VERSION_ENDPOINT_MAC,
  API_VERSION_GW_PRIORITY,
  API_VERSION_VOLUME_SUBPATH,
  compareDockerApiVersions,
  containerFingerprint,
  type DockerConfig,
  type DockerContainer,
  type DockerContainerSummary,
  type DockerCreate,
  type DockerEndpoint,
  type DockerHostConfig,
  type DockerImage,
  type DockerMount,
  hasDynamicPublishedPorts,
  MAX_TESTED_DOCKER_API_VERSION,
  MIN_DOCKER_API_VERSION,
  networkEndpoint,
  parseDockerApiVersion,
  replacementConfig,
  type ReplacementConfigOptions,
  validateContainerApiCompatibility,
} from './docker-container-config';
import {
  buildPullPath,
  DEFAULT_ACR_DOMAIN,
  type OfficialImageSource,
  parseOfficialImage,
  type PlatformDigestResolver,
  resolvePlatformDigestFromGhcrIndex,
  targetImageReference,
  usesLatestTag,
} from './docker-registry';

export {
  API_VERSION_ENDPOINT_MAC,
  API_VERSION_GW_PRIORITY,
  API_VERSION_VOLUME_SUBPATH,
  buildPullPath,
  compareDockerApiVersions,
  containerFingerprint,
  DEFAULT_ACR_DOMAIN,
  hasDynamicPublishedPorts,
  MAX_TESTED_DOCKER_API_VERSION,
  MIN_DOCKER_API_VERSION,
  networkEndpoint,
  parseOfficialImage,
  replacementConfig,
  resolvePlatformDigestFromGhcrIndex,
  targetImageReference,
  usesLatestTag,
  validateContainerApiCompatibility,
};
export type {
  DockerConfig,
  DockerContainer,
  DockerContainerSummary,
  DockerCreate,
  DockerEndpoint,
  DockerHostConfig,
  DockerImage,
  DockerMount,
  OfficialImageSource,
  PlatformDigestResolver,
  ReplacementConfigOptions,
};

function sanitizeDiagnosticText(raw: string): string {
  return Array.from(raw)
    .map((ch) => {
      const code = ch.charCodeAt(0);
      return code < 32 || code === 127 ? ' ' : ch;
    })
    .join('')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);
}

function formatDockerErrorDetail(body: Buffer): string {
  const raw = body.toString('utf8').trim();
  if (!raw) return '';
  let message = raw;
  try {
    const parsed = JSON.parse(raw) as { message?: unknown };
    if (typeof parsed?.message === 'string' && parsed.message.trim()) {
      message = parsed.message.trim();
    }
  } catch {
    /* Non-JSON daemon error body. */
  }
  return sanitizeDiagnosticText(message);
}

function buildHttpError(
  method: string,
  path: string,
  statusCode: number,
  body: Buffer,
): UpdateError {
  if (statusCode !== 404) {
    const safePath = path.split('?')[0];
    const detail = formatDockerErrorDetail(body);
    process.stderr.write(
      `Docker Engine HTTP ${statusCode} ${method} ${safePath}${detail ? `: ${detail}` : ''}\n`,
    );
  }
  const code =
    statusCode === 404
      ? 'DOCKER_NOT_FOUND'
      : statusCode === 409
        ? 'DOCKER_CONFLICT'
        : 'DOCKER_OPERATION_FAILED';
  return new UpdateError(
    code,
    'Docker could not complete the requested operation; check container state and daemon access.',
    statusCode === 409 ? 409 : 503,
  );
}

const MAX_NDJSON_LINE_BYTES = 1024 * 1024;
const MAX_ERROR_BODY_BYTES = 64 * 1024;

export interface DockerVersionInfo {
  ApiVersion?: string;
  MinAPIVersion?: string;
  Version?: string;
  Os?: string;
  Arch?: string;
}

export function negotiateDockerApiVersion(info: DockerVersionInfo): string {
  const serverApi = info.ApiVersion?.trim();
  assert(
    serverApi && parseDockerApiVersion(serverApi),
    'DOCKER_API_UNSUPPORTED',
    'Docker daemon did not report a supported Engine API version.',
  );
  assert(
    compareDockerApiVersions(serverApi, MIN_DOCKER_API_VERSION) >= 0,
    'DOCKER_API_UNSUPPORTED',
    `Automatic Docker updates require Docker Engine API ${MIN_DOCKER_API_VERSION} or newer (daemon reported ${serverApi}).`,
  );
  let target =
    compareDockerApiVersions(serverApi, MAX_TESTED_DOCKER_API_VERSION) > 0
      ? MAX_TESTED_DOCKER_API_VERSION
      : serverApi;
  const serverMin = info.MinAPIVersion?.trim();
  if (serverMin && parseDockerApiVersion(serverMin)) {
    assert(
      compareDockerApiVersions(serverMin, serverApi) <= 0,
      'DOCKER_API_UNSUPPORTED',
      'Docker daemon reported an invalid Engine API version range.',
    );
    if (compareDockerApiVersions(target, serverMin) < 0) {
      target = serverMin;
    }
  }
  return target;
}

export class DockerEngine {
  private negotiatedVersionPromise: Promise<string> | null = null;

  constructor(readonly socket: string) {}

  async apiVersion(): Promise<string> {
    if (!this.negotiatedVersionPromise) {
      this.negotiatedVersionPromise = this.version()
        .then((info) => negotiateDockerApiVersion(info))
        .catch((error) => {
          this.negotiatedVersionPromise = null;
          throw error;
        });
    }
    return this.negotiatedVersionPromise;
  }

  private async resolveApiPath(path: string): Promise<string> {
    if (path === '/version' || /^\/v\d+\.\d+(?:\/|$)/.test(path)) {
      return path;
    }
    const version = await this.apiVersion();
    const normalized = path.startsWith('/') ? path : `/${path}`;
    return `/v${version}${normalized}`;
  }

  private buildRequestOptions(
    method: string,
    path: string,
    timeout: number,
    headers: Record<string, string | number>,
  ) {
    const isHttpLoopback = /^http:\/\/127\.0\.0\.1:\d+$/.test(this.socket);
    if (isHttpLoopback) {
      const url = new URL(path, this.socket);
      return {
        hostname: url.hostname,
        port: Number(url.port),
        path: url.pathname + url.search,
        method,
        timeout,
        headers,
      };
    }
    return {
      socketPath: this.socket,
      path,
      method,
      timeout,
      headers,
    };
  }

  private async requestRaw(
    method: string,
    path: string,
    body?: Buffer | string,
    contentType?: string,
    timeout = 120_000,
    maxBytes = 64 * 1024 * 1024,
  ): Promise<Buffer> {
    return new Promise((resolveCall, rejectCall) => {
      const payload =
        body === undefined
          ? undefined
          : Buffer.isBuffer(body)
            ? body
            : Buffer.from(body, 'utf8');
      const headers: Record<string, string | number> = payload
        ? {
            'Content-Type': contentType ?? 'application/json',
            'Content-Length': payload.byteLength,
          }
        : {};
      const options = this.buildRequestOptions(method, path, timeout, headers);

      const req = httpRequest(options, (response) => {
        const chunks: Buffer[] = [];
        let size = 0;
        response.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > maxBytes) {
            req.destroy(
              new UpdateError(
                'DOCKER_RESPONSE_TOO_LARGE',
                'The Docker daemon response exceeded the maximum allowed size.',
                503,
              ),
            );
          } else {
            chunks.push(chunk);
          }
        });
        response.on('error', (error) =>
          rejectCall(
            error instanceof UpdateError
              ? error
              : new UpdateError(
                  'DOCKER_OPERATION_FAILED',
                  'The Docker daemon stream terminated unexpectedly.',
                  503,
                ),
          ),
        );
        response.on('end', () => {
          const buf = Buffer.concat(chunks);
          const status = response.statusCode ?? 500;
          if (status >= 400) {
            rejectCall(buildHttpError(method, path, status, buf));
            return;
          }
          resolveCall(buf);
        });
      });
      req.on('timeout', () =>
        req.destroy(
          new UpdateError(
            'DOCKER_SOCKET_TIMEOUT',
            'The Docker operation timed out.',
            503,
          ),
        ),
      );
      req.on('error', (error) =>
        rejectCall(
          error instanceof UpdateError
            ? error
            : new UpdateError(
                'DOCKER_SOCKET_UNAVAILABLE',
                'Cannot connect to the configured Docker socket.',
                503,
              ),
        ),
      );
      req.end(payload);
    });
  }

  private async streamPullNdjson(
    path: string,
    timeout = 600_000,
  ): Promise<void> {
    const resolvedPath = await this.resolveApiPath(path);
    return new Promise((resolveStream, rejectStream) => {
      let settled = false;
      const fail = (error: Error) => {
        if (settled) return;
        settled = true;
        rejectStream(error);
      };
      const succeed = () => {
        if (settled) return;
        settled = true;
        resolveStream();
      };
      const options = this.buildRequestOptions(
        'POST',
        resolvedPath,
        timeout,
        {},
      );
      const req = httpRequest(options, (response) => {
        const abort = (error: UpdateError) => {
          fail(error);
          response.destroy();
          req.destroy();
        };
        const status = response.statusCode ?? 500;
        if (status >= 400) {
          const errChunks: Buffer[] = [];
          let errSize = 0;
          response.on('data', (chunk: Buffer) => {
            if (errSize < MAX_ERROR_BODY_BYTES) {
              const slice = chunk.subarray(0, MAX_ERROR_BODY_BYTES - errSize);
              errChunks.push(slice);
              errSize += slice.length;
            }
          });
          response.on('end', () =>
            fail(
              buildHttpError(
                'POST',
                resolvedPath,
                status,
                Buffer.concat(errChunks),
              ),
            ),
          );
          response.on('error', () =>
            fail(
              new UpdateError(
                'IMAGE_PULL_FAILED',
                'The Docker daemon stream terminated unexpectedly.',
                503,
              ),
            ),
          );
          return;
        }

        let remainder = '';
        const inspectLine = (line: string): void => {
          const trimmed = line.trim();
          if (!trimmed) return;
          let row: { error?: unknown; errorDetail?: unknown };
          try {
            row = JSON.parse(trimmed) as {
              error?: unknown;
              errorDetail?: unknown;
            };
          } catch {
            abort(
              new UpdateError(
                'IMAGE_PULL_FAILED',
                'Docker returned an unreadable image pull stream.',
              ),
            );
            return;
          }
          if (row?.error || row?.errorDetail) {
            const detail =
              typeof row.error === 'string'
                ? row.error
                : typeof (row.errorDetail as { message?: unknown })?.message ===
                    'string'
                  ? String((row.errorDetail as { message: string }).message)
                  : '';
            if (detail) {
              process.stderr.write(
                `Docker pull error: ${sanitizeDiagnosticText(detail)}\n`,
              );
            }
            abort(
              new UpdateError(
                'IMAGE_PULL_FAILED',
                'Docker could not download the target image. Check registry connectivity and mirror settings.',
              ),
            );
          }
        };

        response.setEncoding('utf8');
        response.on('data', (chunk: string) => {
          if (settled) return;
          remainder += chunk;
          let newlineIdx = remainder.indexOf('\n');
          while (newlineIdx >= 0) {
            const line = remainder.slice(0, newlineIdx);
            remainder = remainder.slice(newlineIdx + 1);
            if (Buffer.byteLength(line, 'utf8') > MAX_NDJSON_LINE_BYTES) {
              abort(
                new UpdateError(
                  'DOCKER_RESPONSE_TOO_LARGE',
                  'The Docker daemon response exceeded the maximum allowed size.',
                  503,
                ),
              );
              return;
            }
            inspectLine(line);
            if (settled) return;
            newlineIdx = remainder.indexOf('\n');
          }
          if (Buffer.byteLength(remainder, 'utf8') > MAX_NDJSON_LINE_BYTES) {
            abort(
              new UpdateError(
                'DOCKER_RESPONSE_TOO_LARGE',
                'The Docker daemon response exceeded the maximum allowed size.',
                503,
              ),
            );
          }
        });
        response.on('error', (error) =>
          fail(
            error instanceof UpdateError
              ? error
              : new UpdateError(
                  'IMAGE_PULL_FAILED',
                  'The Docker daemon stream terminated unexpectedly.',
                  503,
                ),
          ),
        );
        response.on('end', () => {
          if (settled) return;
          if (remainder.trim()) inspectLine(remainder);
          succeed();
        });
      });
      req.on('timeout', () => {
        fail(
          new UpdateError(
            'DOCKER_SOCKET_TIMEOUT',
            'The Docker operation timed out.',
            503,
          ),
        );
        req.destroy();
      });
      req.on('error', (error) =>
        fail(
          error instanceof UpdateError
            ? error
            : new UpdateError(
                'DOCKER_SOCKET_UNAVAILABLE',
                'Cannot connect to the configured Docker socket.',
                503,
              ),
        ),
      );
      req.end();
    });
  }

  async call<T = unknown>(
    method: string,
    path: string,
    body?: unknown,
    timeout = 120_000,
  ): Promise<T> {
    const resolvedPath = await this.resolveApiPath(path);
    const serialized = body === undefined ? undefined : JSON.stringify(body);
    const buf = await this.requestRaw(
      method,
      resolvedPath,
      serialized,
      'application/json',
      timeout,
      32 * 1024 * 1024,
    );
    const text = buf.toString('utf8');
    if (!text.trim()) return undefined as T;
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new UpdateError(
        'DOCKER_OPERATION_FAILED',
        'Docker returned an unreadable JSON response.',
        503,
      );
    }
  }

  version(): Promise<DockerVersionInfo> {
    return this.call('GET', '/version');
  }

  info(): Promise<{
    OSType: string;
    Architecture?: string;
    SecurityOptions?: string[];
  }> {
    return this.call('GET', '/info');
  }

  list(all = false): Promise<DockerContainerSummary[]> {
    return this.call('GET', `/containers/json?all=${all ? 'true' : 'false'}`);
  }

  inspect(name: string): Promise<DockerContainer> {
    return this.call(
      'GET',
      '/containers/' + encodeURIComponent(name) + '/json',
    );
  }

  async find(name: string): Promise<DockerContainer | null> {
    try {
      return await this.inspect(name);
    } catch (error) {
      if (error instanceof UpdateError && error.code === 'DOCKER_NOT_FOUND')
        return null;
      throw error;
    }
  }

  image(name: string): Promise<DockerImage> {
    return this.call('GET', '/images/' + encodeURIComponent(name) + '/json');
  }

  async tagImage(imageId: string, repo: string, tag: string): Promise<void> {
    await this.call(
      'POST',
      `/images/${encodeURIComponent(imageId)}/tag?repo=${encodeURIComponent(repo)}&tag=${encodeURIComponent(tag)}`,
    );
  }

  async untagImage(repo: string, tag: string): Promise<void> {
    try {
      await this.call(
        'DELETE',
        `/images/${encodeURIComponent(`${repo}:${tag}`)}?noprune=1`,
      );
    } catch (error) {
      if (error instanceof UpdateError && error.code === 'DOCKER_NOT_FOUND') {
        return;
      }
      throw error;
    }
  }

  async pullAndVerify(options: {
    source: OfficialImageSource;
    component: Component;
    version: string;
    manifestSha256: string;
    acrSha256?: string;
    arch?: 'x64' | 'arm64';
    digestResolver?: PlatformDigestResolver;
  }): Promise<DockerImage> {
    const {
      source,
      component,
      version,
      manifestSha256,
      acrSha256,
      arch = 'x64',
      digestResolver = resolvePlatformDigestFromGhcrIndex,
    } = options;

    const expectedSha256 =
      source.registry === 'acr'
        ? (acrSha256 ?? (await digestResolver(component, manifestSha256, arch)))
        : manifestSha256;

    const digestTag = `sha256:${expectedSha256}`;
    await this.streamPullNdjson(
      buildPullPath(source.repository, digestTag),
      600_000,
    );

    const inspected = await this.image(`${source.repository}@${digestTag}`);
    const expectedDigestSuffix = `@${digestTag}`;
    const matchedDigest = (inspected.RepoDigests ?? []).some((digestRef) =>
      digestRef.endsWith(expectedDigestSuffix),
    );
    assert(
      matchedDigest,
      'ARTIFACT_DIGEST_MISMATCH',
      'The downloaded image digest did not match the official release manifest.',
    );

    await this.tagImage(inspected.Id, source.repository, version);
    return inspected;
  }

  async stop(name: string, timeoutSeconds = 60): Promise<void> {
    const current = await this.inspect(name);
    if (current.State.Running || current.State.Status === 'restarting') {
      await this.call(
        'POST',
        `/containers/${encodeURIComponent(current.Id)}/stop?t=${timeoutSeconds}`,
        undefined,
        Math.max(120_000, (timeoutSeconds + 30) * 1000),
      );
    }
    const after = await this.inspect(current.Id);
    assert(
      !after.State.Running && after.State.Status !== 'restarting',
      'SERVICES_STILL_WRITING',
      'The Docker container did not stop within the shutdown window.',
    );
  }

  async updateRestartPolicy(
    name: string,
    restartPolicy: { Name: string; MaximumRetryCount?: number },
  ): Promise<void> {
    await this.call('POST', `/containers/${encodeURIComponent(name)}/update`, {
      RestartPolicy: restartPolicy,
    });
  }

  async start(name: string): Promise<void> {
    await this.call('POST', `/containers/${encodeURIComponent(name)}/start`);
  }

  async remove(name: string): Promise<void> {
    await this.call(
      'DELETE',
      `/containers/${encodeURIComponent(name)}?force=true&v=false`,
    );
  }

  async rename(name: string, target: string): Promise<void> {
    await this.call(
      'POST',
      `/containers/${encodeURIComponent(name)}/rename?name=${encodeURIComponent(target)}`,
    );
  }

  /**
   * Create a container compatibly across older (Synology DSM API 1.41-1.43)
   * and modern Docker daemons (API >= 1.44):
   * - On API >= 1.44, submit all network endpoints directly in
   *   `NetworkingConfig.EndpointsConfig` during `POST /containers/create` so
   *   per-endpoint static MAC addresses and options are applied atomically
   *   without relying on `/networks/<net>/connect`.
   * - On API < 1.44, align `HostConfig.NetworkMode` with the single primary
   *   network in `EndpointsConfig`, then attach remaining networks via
   *   `/networks/<net>/connect`.
   */
  async create(name: string, config: DockerCreate): Promise<string> {
    const negotiatedApi = await this.apiVersion();
    const supportsMultiEndpointCreate =
      compareDockerApiVersions(negotiatedApi, API_VERSION_ENDPOINT_MAC) >= 0;
    const payload = structuredClone(config);
    const existingMode = payload.HostConfig?.NetworkMode;
    const specialNetworkMode =
      existingMode === 'host' ||
      existingMode === 'none' ||
      Boolean(existingMode?.startsWith('container:'));
    const allEndpoints = specialNetworkMode
      ? []
      : Object.entries(payload.NetworkingConfig?.EndpointsConfig ?? {}).filter(
          ([net]) => net !== 'host' && net !== 'none',
        );

    let orderedEndpoints = allEndpoints;
    let deferredEndpoints: [string, DockerEndpoint][] = [];
    if (allEndpoints.length >= 1) {
      let preferredName = existingMode;
      if (
        preferredName &&
        !allEndpoints.some(([net]) => net === preferredName) &&
        /^[a-f0-9]{12,64}$/i.test(preferredName)
      ) {
        const inspectedNet = await this.call<{ Name?: string }>(
          'GET',
          `/networks/${encodeURIComponent(preferredName)}`,
        ).catch(() => null);
        if (inspectedNet?.Name) preferredName = inspectedNet.Name;
      }
      const primaryIndex = preferredName
        ? allEndpoints.findIndex(([net]) => net === preferredName)
        : -1;
      if (primaryIndex > 0) {
        orderedEndpoints = [
          allEndpoints[primaryIndex],
          ...allEndpoints.slice(0, primaryIndex),
          ...allEndpoints.slice(primaryIndex + 1),
        ];
      }
      const [firstNet, firstEndpoint] = orderedEndpoints[0];
      payload.HostConfig = {
        ...payload.HostConfig,
        NetworkMode: firstNet,
      };
      if (supportsMultiEndpointCreate) {
        payload.NetworkingConfig = {
          EndpointsConfig: Object.fromEntries(orderedEndpoints),
        };
      } else {
        payload.NetworkingConfig = {
          EndpointsConfig: { [firstNet]: firstEndpoint },
        };
        deferredEndpoints = orderedEndpoints.slice(1);
      }
    } else if (specialNetworkMode || payload.NetworkingConfig) {
      delete payload.NetworkingConfig;
    }

    const created = await this.call<{ Id: string }>(
      'POST',
      `/containers/create?name=${encodeURIComponent(name)}`,
      payload,
    );

    try {
      for (const [extraNet, endpoint] of deferredEndpoints) {
        await this.call(
          'POST',
          `/networks/${encodeURIComponent(extraNet)}/connect`,
          {
            Container: created.Id,
            EndpointConfig: endpoint,
          },
        );
      }
    } catch (error) {
      await this.remove(created.Id).catch(() => undefined);
      throw error;
    }
    return created.Id;
  }

  async detachNetworks(container: DockerContainer): Promise<void> {
    const actual = await this.inspect(container.Id);
    const actualNetworks = actual.NetworkSettings?.Networks ?? {};
    for (const network of Object.keys(
      container.NetworkSettings?.Networks ?? {},
    )) {
      if (network === 'host' || network === 'none') continue;
      if (!actualNetworks[network]) continue;
      await this.call(
        'POST',
        `/networks/${encodeURIComponent(network)}/disconnect`,
        { Container: container.Id, Force: true },
      );
    }
  }

  async restoreNetworks(
    container: DockerContainer,
    savedNetworks?: Record<string, DockerEndpoint> | null,
  ): Promise<void> {
    const negotiatedApi = await this.apiVersion();
    const includeMac =
      compareDockerApiVersions(negotiatedApi, API_VERSION_ENDPOINT_MAC) >= 0;
    const includeGwPriority =
      compareDockerApiVersions(negotiatedApi, API_VERSION_GW_PRIORITY) >= 0;
    const actual = await this.inspect(container.Id);
    const actualNetworks = actual.NetworkSettings?.Networks ?? {};
    const desiredNetworks =
      savedNetworks ?? container.NetworkSettings?.Networks ?? {};
    for (const [network, endpoint] of Object.entries(desiredNetworks)) {
      if (network === 'host' || network === 'none') continue;
      if (actualNetworks[network]) continue;
      await this.call(
        'POST',
        `/networks/${encodeURIComponent(network)}/connect`,
        {
          Container: container.Id,
          EndpointConfig: networkEndpoint(container, endpoint, {
            includeMac,
            includeGwPriority,
          }),
        },
      );
    }
  }
}
