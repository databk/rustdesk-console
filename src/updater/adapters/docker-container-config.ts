import { posix } from 'node:path';
import { assert } from '../errors';

export interface DockerConfig extends Record<string, unknown> {
  Env?: string[];
  Labels?: Record<string, string>;
  Hostname?: string;
  Image?: string;
  Cmd?: string[] | null;
  Entrypoint?: string[] | null;
  Healthcheck?: { Test?: string[] };
  ExposedPorts?: Record<string, Record<string, never>>;
  Volumes?: Record<string, Record<string, never>>;
  MacAddress?: string;
}

export interface DockerMount extends Record<string, unknown> {
  Type: string;
  Source?: string;
  Target: string;
  ReadOnly?: boolean;
  BindOptions?: Record<string, unknown>;
  VolumeOptions?: {
    NoCopy?: boolean;
    Subpath?: string;
    [key: string]: unknown;
  };
}

export interface DockerHostConfig extends Record<string, unknown> {
  Mounts?: DockerMount[];
  Binds?: string[];
  Tmpfs?: Record<string, string> | null;
  Links?: string[] | null;
  VolumesFrom?: string[] | null;
  ExtraHosts?: string[] | null;
  Dns?: string[] | null;
  DnsSearch?: string[] | null;
  DnsOptions?: string[] | null;
  NetworkMode?: string;
  IpcMode?: string;
  PidMode?: string;
  UTSMode?: string;
  AutoRemove?: boolean;
  RestartPolicy?: { Name: string; MaximumRetryCount?: number };
  PublishAllPorts?: boolean;
  PortBindings?: Record<string, { HostIp: string; HostPort: string }[]>;
}

export interface DockerEndpoint {
  IPAMConfig?: Record<string, unknown> | null;
  Links?: string[] | null;
  Aliases?: string[] | null;
  DriverOpts?: Record<string, string> | null;
  MacAddress?: string;
  IPAddress?: string;
  GlobalIPv6Address?: string;
  GwPriority?: number;
}

export interface DockerCreate extends DockerConfig {
  HostConfig: DockerHostConfig;
  NetworkingConfig?: { EndpointsConfig: Record<string, DockerEndpoint> };
}

export interface DockerContainerSummary {
  Id: string;
  Names?: string[];
  Image: string;
  ImageID?: string;
  State?: string;
  Labels?: Record<string, string>;
}

export interface DockerContainer {
  Id: string;
  Name: string;
  Image: string;
  Config: DockerConfig;
  HostConfig: DockerHostConfig;
  State: { Running: boolean; Status?: string };
  Mounts: {
    Type: string;
    Name?: string;
    Source: string;
    Destination: string;
    RW: boolean;
    Propagation?: string;
  }[];
  NetworkSettings: {
    Networks: Record<string, DockerEndpoint>;
    Ports?: Record<string, { HostIp: string; HostPort: string }[] | null>;
  };
}

export interface DockerImage {
  Id: string;
  Config: DockerConfig;
  RepoDigests?: string[];
  RepoTags?: string[];
}

const BUILD_IDENTITY_ENV = new Set(['APP_VERSION', 'SOURCE_COMMIT']);
const BUILD_IDENTITY_LABELS = new Set([
  'org.opencontainers.image.version',
  'org.opencontainers.image.revision',
]);

export const MIN_DOCKER_API_VERSION = '1.41';
export const MAX_TESTED_DOCKER_API_VERSION = '1.52';
export const API_VERSION_ENDPOINT_MAC = '1.44';
export const API_VERSION_VOLUME_SUBPATH = '1.45';
export const API_VERSION_GW_PRIORITY = '1.48';

export function parseDockerApiVersion(
  version?: string,
): [number, number] | null {
  if (!version) return null;
  const match = /^(\d+)\.(\d+)$/.exec(version.trim());
  if (!match) return null;
  return [Number(match[1]), Number(match[2])];
}

export function compareDockerApiVersions(left: string, right: string): number {
  const a = parseDockerApiVersion(left);
  const b = parseDockerApiVersion(right);
  if (!a || !b) return 0;
  if (a[0] !== b[0]) return a[0] - b[0];
  return a[1] - b[1];
}

export interface ReplacementConfigOptions {
  nextImageId?: string;
  extraLabels?: Record<string, string>;
  /** Negotiated Docker Engine API version (e.g. '1.41', '1.43', '1.52'). */
  apiVersion?: string;
}

export function hasDynamicPublishedPorts(container: DockerContainer): boolean {
  if (container.HostConfig?.PublishAllPorts === true) return true;
  for (const bindings of Object.values(
    container.HostConfig?.PortBindings ?? {},
  )) {
    if (
      Array.isArray(bindings) &&
      (bindings.length === 0 ||
        bindings.some(
          (binding) => !binding.HostPort || binding.HostPort === '0',
        ))
    ) {
      return true;
    }
  }
  return false;
}

export function networkEndpoint(
  container: DockerContainer,
  endpoint: DockerEndpoint,
  options?: { includeMac?: boolean; includeGwPriority?: boolean },
): DockerEndpoint {
  const includeMac = options?.includeMac ?? true;
  const includeGwPriority = options?.includeGwPriority ?? true;
  const preserveMac =
    includeMac &&
    Boolean(endpoint.MacAddress) &&
    (!container.State.Running ||
      endpoint.MacAddress === container.Config.MacAddress);
  return {
    IPAMConfig: endpoint.IPAMConfig ?? undefined,
    Links: endpoint.Links ?? undefined,
    Aliases: endpoint.Aliases?.filter(
      (alias) => alias !== container.Id && alias !== container.Id.slice(0, 12),
    ),
    DriverOpts: endpoint.DriverOpts ?? undefined,
    ...(preserveMac ? { MacAddress: endpoint.MacAddress } : {}),
    ...(includeGwPriority && typeof endpoint.GwPriority === 'number'
      ? { GwPriority: endpoint.GwPriority }
      : {}),
  };
}

export function validateContainerApiCompatibility(
  container: DockerContainer,
  apiVersion: string,
): string | null {
  if (!parseDockerApiVersion(apiVersion)) return null;
  const hasSubpath = (container.HostConfig?.Mounts ?? []).some((mount) =>
    Boolean(mount.VolumeOptions?.Subpath?.trim()),
  );
  if (
    hasSubpath &&
    compareDockerApiVersions(apiVersion, API_VERSION_VOLUME_SUBPATH) < 0
  ) {
    return `VolumeOptions.Subpath requires Docker Engine API ${API_VERSION_VOLUME_SUBPATH} or newer (negotiated ${apiVersion}).`;
  }
  const networks = Object.entries(
    container.NetworkSettings?.Networks ?? {},
  ).filter(([name]) => name !== 'host' && name !== 'none');
  const hasNonZeroGwPriority = networks.some(
    ([, ep]) => typeof ep?.GwPriority === 'number' && ep.GwPriority !== 0,
  );
  if (
    hasNonZeroGwPriority &&
    compareDockerApiVersions(apiVersion, API_VERSION_GW_PRIORITY) < 0
  ) {
    return `Network endpoint GwPriority requires Docker Engine API ${API_VERSION_GW_PRIORITY} or newer (negotiated ${apiVersion}).`;
  }
  if (compareDockerApiVersions(apiVersion, API_VERSION_ENDPOINT_MAC) < 0) {
    const legacyMac = container.Config.MacAddress?.trim() || undefined;
    const preservedEndpointMacs = networks
      .map(([, ep]) => networkEndpoint(container, ep).MacAddress?.trim())
      .filter((mac): mac is string => Boolean(mac));
    const uniqueMacs = new Set<string>(preservedEndpointMacs);
    if (legacyMac) uniqueMacs.add(legacyMac);
    if (preservedEndpointMacs.length > 1 || uniqueMacs.size > 1) {
      return `Per-endpoint static MAC addresses across multiple networks require Docker Engine API ${API_VERSION_ENDPOINT_MAC} or newer (negotiated ${apiVersion}).`;
    }
  }
  return null;
}

export function containerFingerprint(container: DockerContainer): unknown {
  return {
    id: container.Id,
    image: container.Image,
    config: container.Config,
    host: container.HostConfig,
    mounts: [...(container.Mounts ?? [])].sort((left, right) =>
      left.Destination.localeCompare(right.Destination),
    ),
    networks: Object.fromEntries(
      Object.entries(container.NetworkSettings?.Networks ?? {})
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([name, endpoint]) => [
          name,
          networkEndpoint(container, endpoint),
        ]),
    ),
    ports: container.NetworkSettings?.Ports,
  };
}

function equal(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function normalizeMountTarget(value: string): string {
  return posix.resolve('/', value.replace(/\\/g, '/'));
}

function parseBindTarget(bind: string): string | undefined {
  // Parse from the right so Windows drive letters (`C:\data:/data:rw`) or colons in host paths work.
  const parts = bind.split(':');
  if (parts.length < 2) return undefined;
  const last = parts[parts.length - 1];
  const looksLikeOptions =
    parts.length >= 3 &&
    !last.startsWith('/') &&
    /^(ro|rw|z|Z|delegated|cached|consistent|copy|nocopy|r?(private|shared|slave|unbindable))(,(ro|rw|z|Z|delegated|cached|consistent|copy|nocopy|r?(private|shared|slave|unbindable)))*$/.test(
      last,
    );
  const rawTarget = looksLikeOptions ? parts[parts.length - 2] : last;
  return rawTarget ? normalizeMountTarget(rawTarget) : undefined;
}

function normalizeDockerLink(link: string): string {
  // Docker inspect expands `--link foo:bar` into `/foo:/this-container/bar`.
  const idx = link.indexOf(':');
  if (idx < 0) return link;
  const src = link.slice(0, idx).replace(/^\/+/, '');
  const dest = link.slice(idx + 1).replace(/^\/+/, '');
  const slash = dest.lastIndexOf('/');
  const alias = slash >= 0 ? dest.slice(slash + 1) : dest;
  return src && alias ? `${src}:${alias}` : link;
}

function preservePortBindings(
  container: DockerContainer,
  config: DockerConfig,
  host: DockerHostConfig,
  isContainerNetwork: boolean,
): void {
  assert(
    !hasDynamicPublishedPorts(container),
    'DEPLOYMENT_DYNAMIC_PORTS_UNSUPPORTED',
    'Dynamic host port bindings are not supported for automatic container recreation.',
  );
  if (isContainerNetwork) return;
  for (const port of Object.keys(host.PortBindings ?? {})) {
    config.ExposedPorts ??= {};
    if (!(port in config.ExposedPorts)) {
      config.ExposedPorts[port] = {};
    }
  }
}

function preserveVolumeMounts(
  container: DockerContainer,
  host: DockerHostConfig,
): void {
  host.Mounts ??= [];
  const inspectedVolumesByDest = new Map<
    string,
    DockerContainer['Mounts'][number]
  >();
  for (const mount of container.Mounts ?? []) {
    if (mount.Type === 'volume' && mount.Name) {
      inspectedVolumesByDest.set(
        normalizeMountTarget(mount.Destination),
        mount,
      );
    }
  }
  for (const mount of host.Mounts) {
    if (mount.Type === 'volume' && !mount.Source && mount.Target) {
      const matched = inspectedVolumesByDest.get(
        normalizeMountTarget(mount.Target),
      );
      if (matched?.Name) {
        mount.Source = matched.Name;
        mount.VolumeOptions = {
          ...(mount.VolumeOptions ?? {}),
          NoCopy: true,
        };
      }
    }
  }
  if (Array.isArray(host.Binds) && host.Binds.length > 0) {
    host.Binds = host.Binds.filter((bind) => {
      if (bind.includes(':')) return true;
      return !inspectedVolumesByDest.has(normalizeMountTarget(bind));
    });
  }
  const destinations = new Set<string>([
    ...host.Mounts.filter((m) => Boolean(m.Target)).map((m) =>
      normalizeMountTarget(m.Target),
    ),
    ...(host.Binds ?? [])
      .map(parseBindTarget)
      .filter((t): t is string => Boolean(t)),
  ]);
  const hasVolumesFrom =
    Array.isArray(host.VolumesFrom) && host.VolumesFrom.length > 0;
  if (!hasVolumesFrom) {
    for (const mount of container.Mounts ?? []) {
      const normalizedDest = normalizeMountTarget(mount.Destination);
      if (
        mount.Type === 'volume' &&
        mount.Name &&
        !destinations.has(normalizedDest)
      ) {
        destinations.add(normalizedDest);
        host.Mounts.push({
          Type: 'volume',
          Source: mount.Name,
          Target: normalizedDest,
          ReadOnly: !mount.RW,
          VolumeOptions: { NoCopy: true },
        });
      }
    }
  }
}

export function replacementConfig(
  container: DockerContainer,
  oldDefaults: DockerConfig,
  nextDefaults: DockerConfig,
  image: string,
  options?: ReplacementConfigOptions,
): DockerCreate {
  if (options?.apiVersion) {
    const incompatibility = validateContainerApiCompatibility(
      container,
      options.apiVersion,
    );
    assert(
      !incompatibility,
      'DOCKER_API_FEATURE_UNSUPPORTED',
      incompatibility ??
        'Container configuration is incompatible with the Docker Engine API version.',
    );
  }
  const supportsEndpointMac =
    !options?.apiVersion ||
    compareDockerApiVersions(options.apiVersion, API_VERSION_ENDPOINT_MAC) >= 0;
  const supportsGwPriority =
    !options?.apiVersion ||
    compareDockerApiVersions(options.apiVersion, API_VERSION_GW_PRIORITY) >= 0;

  const config = structuredClone(container.Config);
  const legacyMac = config.MacAddress?.trim() || undefined;
  // Top-level Config.MacAddress is deprecated on Docker Engine 29+ (API v1.52+ returns 400).
  // API >= 1.44 configures MAC per endpoint; API 1.41-1.43 (e.g. DSM 7.1/7.2) ignores endpoint
  // MAC and requires top-level Config.MacAddress.
  delete config.MacAddress;

  for (const field of [
    'Cmd',
    'Entrypoint',
    'WorkingDir',
    'User',
    'Healthcheck',
    'StopSignal',
    'Shell',
  ]) {
    if (equal(config[field], oldDefaults[field])) {
      if (nextDefaults[field] === undefined) delete config[field];
      else config[field] = structuredClone(nextDefaults[field]);
    }
  }

  const parseEnvMap = (items?: string[] | null) =>
    new Map(
      (items ?? []).map((entry) => {
        const idx = entry.indexOf('=');
        return idx < 0 ? [entry, entry] : [entry.slice(0, idx), entry];
      }),
    );
  const oldEnv = parseEnvMap(oldDefaults.Env);
  const nextEnv = parseEnvMap(nextDefaults.Env);
  for (const [key, fullEntry] of parseEnvMap(config.Env)) {
    if (BUILD_IDENTITY_ENV.has(key)) continue;
    if (oldEnv.get(key) !== fullEntry) nextEnv.set(key, fullEntry);
  }
  config.Env = [...nextEnv.values()];

  for (const field of ['Labels', 'ExposedPorts', 'Volumes'] as const) {
    const currentMap = (config[field] ?? {}) as Record<string, unknown>;
    const oldMap = (oldDefaults[field] ?? {}) as Record<string, unknown>;
    const nextMap = (nextDefaults[field] ?? {}) as Record<string, unknown>;
    const overrides = Object.fromEntries(
      Object.entries(currentMap).filter(
        ([key, value]) =>
          !(field === 'Labels' && BUILD_IDENTITY_LABELS.has(key)) &&
          !equal(oldMap[key], value),
      ),
    );
    config[field] = {
      ...structuredClone(nextMap),
      ...structuredClone(overrides),
    } as never;
  }

  if (options?.nextImageId && config.Labels?.['com.docker.compose.image']) {
    config.Labels['com.docker.compose.image'] = options.nextImageId;
  }
  if (options?.extraLabels) {
    config.Labels = {
      ...(config.Labels ?? {}),
      ...options.extraLabels,
    };
  }

  config.Image = image;
  const host = structuredClone(container.HostConfig);
  const isContainerNetwork = Boolean(
    host.NetworkMode?.startsWith('container:'),
  );
  const specialNetworkMode =
    host.NetworkMode === 'host' ||
    host.NetworkMode === 'none' ||
    isContainerNetwork;
  if (isContainerNetwork) {
    delete config.ExposedPorts;
  }
  if (
    (config.Hostname && config.Hostname === container.Id.slice(0, 12)) ||
    isContainerNetwork ||
    host.UTSMode === 'host'
  ) {
    delete config.Hostname;
  }
  if (Array.isArray(host.Links) && host.Links.length > 0) {
    host.Links = host.Links.map(normalizeDockerLink);
  }

  preservePortBindings(container, config, host, isContainerNetwork);
  preserveVolumeMounts(container, host);

  const nonSpecialNetworks = specialNetworkMode
    ? []
    : Object.entries(container.NetworkSettings?.Networks ?? {}).filter(
        ([name]) => name !== 'host' && name !== 'none',
      );
  const endpoints = Object.fromEntries(
    nonSpecialNetworks.map(([name, value]) => [
      name,
      networkEndpoint(container, value, {
        includeMac: supportsEndpointMac,
        includeGwPriority: supportsGwPriority,
      }),
    ]),
  );
  if (supportsEndpointMac) {
    if (legacyMac) {
      const endpointKeys = Object.keys(endpoints);
      const primaryKey =
        host.NetworkMode && host.NetworkMode in endpoints
          ? host.NetworkMode
          : endpointKeys[0];
      if (primaryKey && !endpoints[primaryKey].MacAddress) {
        endpoints[primaryKey] = {
          ...endpoints[primaryKey],
          MacAddress: legacyMac,
        };
      }
    }
  } else if (!specialNetworkMode) {
    const preservedEndpointMac = nonSpecialNetworks
      .map(([, value]) => networkEndpoint(container, value).MacAddress?.trim())
      .find((mac): mac is string => Boolean(mac));
    const staticMac = legacyMac ?? preservedEndpointMac;
    if (staticMac) {
      config.MacAddress = staticMac;
    }
  }
  return {
    ...config,
    HostConfig: host,
    NetworkingConfig:
      Object.keys(endpoints).length > 0
        ? { EndpointsConfig: endpoints }
        : undefined,
  };
}
