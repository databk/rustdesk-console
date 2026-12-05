import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { SystemSetting } from '../settings/entities/system-setting.entity';
import { GeneralSettingsService } from '../settings/services/general-settings.service';
import { UpdateWebClientSettingsDto } from './dto/web-client-settings.dto';
import {
  type IceServerConfig,
  type IceServersResolution,
  MAX_ICE_SERVERS,
  parseAndValidateIceServers,
} from './web-client-ice.util';

export {
  type IceServerConfig,
  type IceServersResolution,
  MAX_ICE_SERVERS,
  parseAndValidateIceServers,
};

/** Raw web client settings as stored in the database */
export interface WebClientSettings {
  enabled: boolean;
  webrtcEnabled?: boolean;
  iceServers?: string;
  idServerUrl?: string;
  relayServerUrl?: string;
  serverPublicKey?: string;
  allowedOrigin?: string;
  /** @deprecated Legacy upstream override, merged into idServerUrl when present */
  idUpstreamUrl?: string;
  /** @deprecated Legacy upstream override, merged into relayServerUrl when present */
  relayUpstreamUrl?: string;
}

/** Raw web client settings enriched with the site frontend URL fallback */
export interface ActiveWebClientSettings extends WebClientSettings {
  fallbackSiteFrontendUrl?: string;
  /** True when an optional site-settings lookup failed and fallback could not be verified */
  siteFrontendUrlFailed?: boolean;
}

/** Fully validated web client configuration for internal consumers */
export interface ValidatedWebClientConfig {
  idServerUrl: string;
  relayServerUrl: string;
  serverPublicKey: string;
  allowedOrigins: string[];
  allowedOriginInherited: boolean;
  webrtcEnabled: boolean;
  iceServers: IceServerConfig[];
}

/** Web client settings projection returned by the settings API */
export interface WebClientSettingsView {
  enabled: boolean;
  webrtcEnabled: boolean;
  iceServers: string;
  idServerUrl: string;
  relayServerUrl: string;
  serverPublicKey: string;
  allowedOrigin: string;
  effectiveAllowedOrigins: string[];
  allowedOriginInherited: boolean;
  siteFrontendOrigin: string;
  /** @deprecated Kept for API backward compatibility */
  idUpstreamUrl: string;
  /** @deprecated Kept for API backward compatibility */
  relayUpstreamUrl: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface WebClientSettingsIssue {
  field: string;
  message: string;
}

export class InvalidWebClientSettingsError extends Error {
  constructor(readonly issues: WebClientSettingsIssue[]) {
    super('Invalid web client settings');
  }
}

export const MAX_ALLOWED_ORIGINS = 16;

const FIELD_LABELS: Record<string, string> = {
  idServerUrl: 'idServerUrl',
  relayServerUrl: 'relayServerUrl',
  serverPublicKey: 'serverPublicKey',
  allowedOrigin: 'allowedOrigin',
  idUpstreamUrl: 'idUpstreamUrl',
  relayUpstreamUrl: 'relayUpstreamUrl',
  iceServers: 'iceServers',
  webrtcEnabled: 'webrtcEnabled',
};

const LOOPBACK_IPV4 =
  /^127\.(?:25[0-5]|2[0-4]\d|1?\d?\d)\.(?:25[0-5]|2[0-4]\d|1?\d?\d)\.(?:25[0-5]|2[0-4]\d|1?\d?\d)$/;

/**
 * Matches hostnames considered potentially trustworthy (Secure Context) over
 * plain HTTP by browsers per W3C Secure Contexts / RFC 6761.
 */
const LOCALHOST_SUBDOMAIN = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+localhost$/;

export function isLoopbackHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return (
    lower === 'localhost' ||
    LOCALHOST_SUBDOMAIN.test(lower) ||
    lower === '[::1]' ||
    LOOPBACK_IPV4.test(lower)
  );
}

/**
 * Validate and trim a WebSocket URL (`ws://` or `wss://`).
 * Rejects whitespace inside the URL, backslashes, queries, fragments,
 * credentials, and missing authority/hostname.
 */
export function normalizeWebSocketUrl(
  value: string | undefined,
): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || /[\s\\?#]/.test(trimmed)) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (
    !['ws:', 'wss:'].includes(url.protocol) ||
    !url.hostname ||
    url.username ||
    url.password ||
    !trimmed.toLowerCase().startsWith(`${url.protocol}//`) ||
    trimmed.split('/')[2].includes('@')
  )
    return null;
  return trimmed;
}

/**
 * Validate and normalize a single browser origin entry.
 * Accepts `https://` origins and loopback `http://` origins (`localhost`,
 * `*.localhost`, `127.x.y.z`, `[::1]`). Trailing slashes are normalized away
 * via `url.origin`. When `allowPath` is true (used for inheriting
 * `site.frontendUrl`), non-root paths are also stripped to extract the origin.
 */
export function normalizeAllowedOriginEntry(
  raw: string | undefined,
  allowPath = false,
): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || /[\s\\?#]/.test(trimmed)) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (
    !url.hostname ||
    url.username ||
    url.password ||
    !trimmed.toLowerCase().startsWith(`${url.protocol}//`) ||
    trimmed.split('/')[2].includes('@')
  )
    return null;
  const allowedProtocol =
    url.protocol === 'https:' ||
    (url.protocol === 'http:' && isLoopbackHostname(url.hostname));
  if (!allowedProtocol) return null;
  if (!allowPath && url.pathname !== '/' && url.pathname !== '') return null;
  return url.origin;
}

export interface AllowedOriginResolution {
  origins: string[];
  inherited: boolean;
  valid: boolean;
}

/**
 * Resolve explicit allowedOrigin text (newline- or comma-separated) or fall
 * back to General Settings `site.frontendUrl` when left empty.
 */
export function resolveAllowedOrigins(
  raw: string | undefined,
  fallbackSiteFrontendUrl?: string,
): AllowedOriginResolution {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  const explicitParts = trimmed
    ? trimmed
        .split(/[\r\n,]+/)
        .map((item) => item.trim())
        .filter((item) => item.length > 0)
    : [];

  if (trimmed.length > 0 && explicitParts.length === 0) {
    return { origins: [], inherited: false, valid: false };
  }

  if (explicitParts.length > 0) {
    if (explicitParts.length > MAX_ALLOWED_ORIGINS) {
      return { origins: [], inherited: false, valid: false };
    }
    const origins: string[] = [];
    const seen = new Set<string>();
    for (const part of explicitParts) {
      const normalized = normalizeAllowedOriginEntry(part, false);
      if (!normalized) {
        return { origins: [], inherited: false, valid: false };
      }
      if (!seen.has(normalized)) {
        seen.add(normalized);
        origins.push(normalized);
      }
    }
    return { origins, inherited: false, valid: true };
  }

  const inherited = normalizeAllowedOriginEntry(fallbackSiteFrontendUrl, true);
  if (inherited) {
    return { origins: [inherited], inherited: true, valid: true };
  }
  return { origins: [], inherited: false, valid: false };
}

/**
 * Validate and trim a 32-byte canonical base64 Ed25519 server public key.
 */
export function normalizeServerPublicKey(
  value: string | undefined,
): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const decoded = Buffer.from(trimmed, 'base64');
  if (decoded.length !== 32 || decoded.toString('base64') !== trimmed) {
    return null;
  }
  return trimmed;
}

function makeIssue(field: string): WebClientSettingsIssue {
  return { field, message: `Invalid ${FIELD_LABELS[field] ?? field}` };
}

/**
 * Validate raw web client settings.
 * Returns null when the web client is disabled.
 * Throws InvalidWebClientSettingsError with all field issues when enabled and
 * misconfigured.
 */
export function resolveWebClientSettings(
  settings: WebClientSettings,
  fallbackSiteFrontendUrl?: string,
): ValidatedWebClientConfig | null {
  if (!settings.enabled) return null;
  const issues: WebClientSettingsIssue[] = [];

  const rawIdServer = settings.idServerUrl?.trim() ?? '';
  const rawIdUpstream = settings.idUpstreamUrl?.trim() ?? '';
  const validIdServer = rawIdServer ? normalizeWebSocketUrl(rawIdServer) : null;
  const validIdUpstream = rawIdUpstream
    ? normalizeWebSocketUrl(rawIdUpstream)
    : null;
  if (rawIdUpstream && !validIdUpstream) {
    issues.push(makeIssue('idUpstreamUrl'));
  }
  if (rawIdServer && !validIdServer) {
    issues.push(makeIssue('idServerUrl'));
  } else if (!rawIdServer && !rawIdUpstream) {
    issues.push(makeIssue('idServerUrl'));
  }
  const effectiveIdServerUrl = validIdUpstream ?? validIdServer;

  const rawRelayServer = settings.relayServerUrl?.trim() ?? '';
  const rawRelayUpstream = settings.relayUpstreamUrl?.trim() ?? '';
  const validRelayServer = rawRelayServer
    ? normalizeWebSocketUrl(rawRelayServer)
    : null;
  const validRelayUpstream = rawRelayUpstream
    ? normalizeWebSocketUrl(rawRelayUpstream)
    : null;
  if (rawRelayUpstream && !validRelayUpstream) {
    issues.push(makeIssue('relayUpstreamUrl'));
  }
  if (rawRelayServer && !validRelayServer) {
    issues.push(makeIssue('relayServerUrl'));
  } else if (!rawRelayServer && !rawRelayUpstream) {
    issues.push(makeIssue('relayServerUrl'));
  }
  const effectiveRelayServerUrl = validRelayUpstream ?? validRelayServer;

  const serverPublicKey = normalizeServerPublicKey(settings.serverPublicKey);
  if (!serverPublicKey) {
    issues.push(makeIssue('serverPublicKey'));
  }

  const originResolution = resolveAllowedOrigins(
    settings.allowedOrigin,
    fallbackSiteFrontendUrl,
  );
  if (!originResolution.valid || originResolution.origins.length === 0) {
    issues.push(makeIssue('allowedOrigin'));
  }

  const iceResolution = parseAndValidateIceServers(settings.iceServers);
  if (!iceResolution.valid) {
    issues.push(makeIssue('iceServers'));
  }

  if (issues.length > 0) {
    throw new InvalidWebClientSettingsError(issues);
  }

  return {
    idServerUrl: effectiveIdServerUrl!,
    relayServerUrl: effectiveRelayServerUrl!,
    serverPublicKey: serverPublicKey!,
    allowedOrigins: originResolution.origins,
    allowedOriginInherited: originResolution.inherited,
    webrtcEnabled: Boolean(settings.webrtcEnabled),
    iceServers: iceResolution.servers,
  };
}

/**
 * Web client settings service
 * Manages web client configuration using the generic SystemSetting table,
 * following the SmtpSettingsService pattern.
 */
@Injectable()
export class WebClientSettingsService {
  private readonly logger = new Logger(WebClientSettingsService.name);
  private readonly commitListeners = new Set<
    (
      committed: WebClientSettings,
      siteFallback?: { frontendUrl: string },
    ) => void
  >();
  private updateQueue: Promise<unknown> = Promise.resolve();

  /** Setting category */
  private readonly CATEGORY = 'webClient';

  /** Web client setting keys */
  private readonly KEYS = {
    ENABLED: 'webClient.enabled',
    WEBRTC_ENABLED: 'webClient.webrtcEnabled',
    ICE_SERVERS: 'webClient.iceServers',
    ID_SERVER_URL: 'webClient.idServerUrl',
    RELAY_SERVER_URL: 'webClient.relayServerUrl',
    SERVER_PUBLIC_KEY: 'webClient.serverPublicKey',
    ALLOWED_ORIGIN: 'webClient.allowedOrigin',
    ID_UPSTREAM_URL: 'webClient.idUpstreamUrl',
    RELAY_UPSTREAM_URL: 'webClient.relayUpstreamUrl',
  } as const;

  constructor(
    @InjectRepository(SystemSetting)
    private settingRepository: Repository<SystemSetting>,
    @Optional()
    private readonly generalSettings?: GeneralSettingsService,
  ) {}

  /**
   * Register a synchronous listener invoked immediately after a settings
   * transaction commits, before any follow-up response view read.
   */
  onSettingsCommitted(
    listener: (
      committed: WebClientSettings,
      siteFallback?: { frontendUrl: string },
    ) => void,
  ): () => void {
    this.commitListeners.add(listener);
    return () => {
      this.commitListeners.delete(listener);
    };
  }

  /**
   * Get raw web client settings plus the site frontend URL fallback
   * (for internal service use). Only fails on site-settings errors when
   * an enabled configuration actually depends on the inherited fallback.
   */
  async getActiveConfig(options?: {
    requireSiteFallback?: boolean;
  }): Promise<ActiveWebClientSettings> {
    const map = await this.getSettingsMap();
    const parsed = this.parseSettings(map);
    const needsSiteFallback =
      options?.requireSiteFallback ??
      (parsed.enabled && !parsed.allowedOrigin?.trim());
    const siteResult = await this.readSiteFrontendUrlStatus(needsSiteFallback);
    return {
      ...parsed,
      ...(siteResult.value
        ? { fallbackSiteFrontendUrl: siteResult.value }
        : {}),
      ...(siteResult.resolved ? {} : { siteFrontendUrlFailed: true }),
    };
  }

  /**
   * Get web client settings (for API responses).
   * Throws NotFoundException if the configuration does not exist.
   */
  async getSettings(
    prefetchedSiteFrontendUrl?: string,
  ): Promise<WebClientSettingsView> {
    const [settings, fallbackSiteFrontendUrl] = await Promise.all([
      this.getSettingsMap(),
      prefetchedSiteFrontendUrl !== undefined
        ? Promise.resolve(prefetchedSiteFrontendUrl)
        : this.readSiteFrontendUrl(),
    ]);
    if (!settings.has(this.KEYS.ENABLED))
      throw new NotFoundException('Web client configuration does not exist');
    const anySetting = await this.settingRepository.findOne({
      where: { key: this.KEYS.ENABLED },
    });
    const parsed = this.parseSettings(settings);
    const originResolution = resolveAllowedOrigins(
      parsed.allowedOrigin,
      fallbackSiteFrontendUrl,
    );
    const siteFrontendOrigin =
      normalizeAllowedOriginEntry(fallbackSiteFrontendUrl, true) ?? '';
    return {
      enabled: parsed.enabled,
      webrtcEnabled: Boolean(parsed.webrtcEnabled),
      iceServers: parsed.iceServers ?? '',
      idServerUrl: parsed.idUpstreamUrl || parsed.idServerUrl || '',
      relayServerUrl: parsed.relayUpstreamUrl || parsed.relayServerUrl || '',
      serverPublicKey: parsed.serverPublicKey ?? '',
      allowedOrigin: parsed.allowedOrigin ?? '',
      effectiveAllowedOrigins: originResolution.origins,
      allowedOriginInherited: originResolution.inherited,
      siteFrontendOrigin,
      idUpstreamUrl: parsed.idUpstreamUrl ?? '',
      relayUpstreamUrl: parsed.relayUpstreamUrl ?? '',
      createdAt: anySetting?.createdAt || new Date(),
      updatedAt: anySetting?.updatedAt || new Date(),
    };
  }

  /**
   * Update web client settings (Upsert semantics).
   * Only updates the provided fields; when the merged configuration is
   * enabled it must be fully valid before anything is persisted.
   */
  async updateSettings(
    dto: UpdateWebClientSettingsDto,
  ): Promise<WebClientSettingsView> {
    await this.runSerializedUpdate(async () => {
      const [settingsMap, siteResult] = await Promise.all([
        this.getSettingsMap(),
        this.readSiteFrontendUrlStatus(),
      ]);
      const fallbackSiteFrontendUrl = siteResult.value;
      const current = this.parseSettings(settingsMap);

      const trimOptionalString = (
        field: WebClientSettingsIssue['field'],
        value: unknown,
        fallback: string | undefined,
      ): string | undefined => {
        if (value === undefined) return fallback;
        if (typeof value !== 'string') {
          throw new BadRequestException({
            message: 'Invalid web client configuration',
            issues: [makeIssue(field)],
          });
        }
        return value.trim();
      };

      const nextIdServerUrl = trimOptionalString(
        'idServerUrl',
        dto.idServerUrl,
        current.idServerUrl,
      );
      const nextRelayServerUrl = trimOptionalString(
        'relayServerUrl',
        dto.relayServerUrl,
        current.relayServerUrl,
      );
      const nextServerPublicKey = trimOptionalString(
        'serverPublicKey',
        dto.serverPublicKey,
        current.serverPublicKey,
      );
      const nextAllowedOrigin = trimOptionalString(
        'allowedOrigin',
        dto.allowedOrigin,
        current.allowedOrigin,
      );
      const nextIceServers = trimOptionalString(
        'iceServers',
        dto.iceServers,
        current.iceServers,
      );
      if (
        dto.webrtcEnabled !== undefined &&
        typeof dto.webrtcEnabled !== 'boolean'
      ) {
        throw new BadRequestException({
          message: 'Invalid web client configuration',
          issues: [makeIssue('webrtcEnabled')],
        });
      }

      // When updating the unified idServerUrl/relayServerUrl without explicitly
      // supplying legacy upstream overrides, clear any stale legacy override so
      // it cannot silently shadow the newly saved address.
      const clearLegacyIdUpstream =
        dto.idServerUrl !== undefined && dto.idUpstreamUrl === undefined;
      const clearLegacyRelayUpstream =
        dto.relayServerUrl !== undefined && dto.relayUpstreamUrl === undefined;

      const nextIdUpstreamUrl = trimOptionalString(
        'idUpstreamUrl',
        dto.idUpstreamUrl,
        clearLegacyIdUpstream ? undefined : current.idUpstreamUrl,
      );
      const nextRelayUpstreamUrl = trimOptionalString(
        'relayUpstreamUrl',
        dto.relayUpstreamUrl,
        clearLegacyRelayUpstream ? undefined : current.relayUpstreamUrl,
      );

      const merged: WebClientSettings = {
        enabled: dto.enabled ?? current.enabled,
        webrtcEnabled: dto.webrtcEnabled ?? Boolean(current.webrtcEnabled),
        iceServers: nextIceServers || undefined,
        idServerUrl: nextIdServerUrl || undefined,
        relayServerUrl: nextRelayServerUrl || undefined,
        serverPublicKey: nextServerPublicKey || undefined,
        allowedOrigin: nextAllowedOrigin || undefined,
        idUpstreamUrl: nextIdUpstreamUrl || undefined,
        relayUpstreamUrl: nextRelayUpstreamUrl || undefined,
      };

      let validated: ValidatedWebClientConfig | null = null;
      if (merged.enabled) {
        try {
          validated = resolveWebClientSettings(merged, fallbackSiteFrontendUrl);
        } catch (error) {
          if (error instanceof InvalidWebClientSettingsError)
            throw new BadRequestException({
              message: 'Invalid web client configuration',
              issues: error.issues,
            });
          throw error;
        }
      }

      const updates: Record<string, string> = {};
      if (dto.enabled !== undefined)
        updates[this.KEYS.ENABLED] = String(dto.enabled);
      if (dto.webrtcEnabled !== undefined)
        updates[this.KEYS.WEBRTC_ENABLED] = String(dto.webrtcEnabled);
      if (dto.iceServers !== undefined) {
        const parsedIce = parseAndValidateIceServers(nextIceServers);
        if (!parsedIce.valid) {
          throw new BadRequestException({
            message: 'Invalid web client configuration',
            issues: [makeIssue('iceServers')],
          });
        }
        updates[this.KEYS.ICE_SERVERS] = parsedIce.canonicalText;
      }
      if (dto.idServerUrl !== undefined)
        updates[this.KEYS.ID_SERVER_URL] = nextIdServerUrl ?? '';
      if (dto.relayServerUrl !== undefined)
        updates[this.KEYS.RELAY_SERVER_URL] = nextRelayServerUrl ?? '';
      if (dto.serverPublicKey !== undefined)
        updates[this.KEYS.SERVER_PUBLIC_KEY] = nextServerPublicKey ?? '';
      if (dto.allowedOrigin !== undefined) {
        // Persist canonical origin strings when explicit origins are valid.
        if (validated && !validated.allowedOriginInherited) {
          updates[this.KEYS.ALLOWED_ORIGIN] =
            validated.allowedOrigins.join('\n');
        } else {
          updates[this.KEYS.ALLOWED_ORIGIN] = nextAllowedOrigin ?? '';
        }
      }
      if (dto.idUpstreamUrl !== undefined)
        updates[this.KEYS.ID_UPSTREAM_URL] = nextIdUpstreamUrl ?? '';
      else if (
        clearLegacyIdUpstream &&
        Boolean(settingsMap.get(this.KEYS.ID_UPSTREAM_URL))
      )
        updates[this.KEYS.ID_UPSTREAM_URL] = '';
      if (dto.relayUpstreamUrl !== undefined)
        updates[this.KEYS.RELAY_UPSTREAM_URL] = nextRelayUpstreamUrl ?? '';
      else if (
        clearLegacyRelayUpstream &&
        Boolean(settingsMap.get(this.KEYS.RELAY_UPSTREAM_URL))
      )
        updates[this.KEYS.RELAY_UPSTREAM_URL] = '';

      if (Object.keys(updates).length > 0)
        await this.setMultipleSettings(updates);

      const committed: WebClientSettings = {
        ...merged,
        iceServers:
          dto.iceServers !== undefined
            ? updates[this.KEYS.ICE_SERVERS] || undefined
            : merged.iceServers,
        allowedOrigin:
          dto.allowedOrigin !== undefined &&
          validated &&
          !validated.allowedOriginInherited
            ? validated.allowedOrigins.join('\n')
            : merged.allowedOrigin,
      };
      const siteFallback = siteResult.resolved
        ? { frontendUrl: siteResult.value }
        : undefined;
      for (const listener of this.commitListeners) {
        try {
          listener(committed, siteFallback);
        } catch (error) {
          this.logger.warn(
            `Web client settings commit listener failed: ${String(error)}`,
          );
        }
      }
    });

    this.logger.log('Web client configuration updated');
    return this.getSettings();
  }

  private runSerializedUpdate<T>(task: () => Promise<T>): Promise<T> {
    const next = this.updateQueue.then(task, task);
    this.updateQueue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private async readSiteFrontendUrlStatus(
    throwOnError = false,
  ): Promise<{ value: string; resolved: boolean }> {
    if (!this.generalSettings) return { value: '', resolved: true };
    try {
      const site = await this.generalSettings.getSiteSettings();
      return { value: site.frontendUrl || '', resolved: true };
    } catch (error) {
      if (throwOnError) throw error;
      this.logger.warn(
        `Unable to load general site settings for web client origin fallback: ${String(error)}`,
      );
      return { value: '', resolved: false };
    }
  }

  private async readSiteFrontendUrl(throwOnError = false): Promise<string> {
    const result = await this.readSiteFrontendUrlStatus(throwOnError);
    return result.value;
  }

  private parseSettings(map: Map<string, string>): WebClientSettings {
    return {
      enabled: map.get(this.KEYS.ENABLED) === 'true',
      webrtcEnabled: map.get(this.KEYS.WEBRTC_ENABLED) === 'true',
      iceServers: map.get(this.KEYS.ICE_SERVERS) || undefined,
      idServerUrl: map.get(this.KEYS.ID_SERVER_URL) || undefined,
      relayServerUrl: map.get(this.KEYS.RELAY_SERVER_URL) || undefined,
      serverPublicKey: map.get(this.KEYS.SERVER_PUBLIC_KEY) || undefined,
      allowedOrigin: map.get(this.KEYS.ALLOWED_ORIGIN) || undefined,
      idUpstreamUrl: map.get(this.KEYS.ID_UPSTREAM_URL) || undefined,
      relayUpstreamUrl: map.get(this.KEYS.RELAY_UPSTREAM_URL) || undefined,
    };
  }

  private async getSettingsMap(): Promise<Map<string, string>> {
    const settings = await this.settingRepository.find({
      where: { category: this.CATEGORY },
    });
    const map = new Map<string, string>();
    for (const setting of settings) map.set(setting.key, setting.value);
    return map;
  }

  private async setMultipleSettings(
    data: Record<string, string>,
  ): Promise<void> {
    const entries = Object.entries(data);
    if (entries.length === 0) return;

    const persistAll = async (repo: Repository<SystemSetting>) => {
      for (const [key, value] of entries) {
        const isSensitive = key === this.KEYS.ICE_SERVERS;
        let setting = await repo.findOne({ where: { key } });
        if (setting) {
          setting.value = value;
          setting.isSensitive = isSensitive;
        } else {
          setting = repo.create({
            key,
            value,
            category: this.CATEGORY,
            isSensitive,
            description: `Web client setting ${key}`,
          });
        }
        await repo.save(setting);
      }
    };

    const manager = this.settingRepository.manager;
    if (manager && typeof manager.transaction === 'function') {
      await manager.transaction(async (txManager) => {
        await persistAll(txManager.getRepository(SystemSetting));
      });
    } else {
      await persistAll(this.settingRepository);
    }
  }
}
