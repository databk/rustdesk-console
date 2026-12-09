import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { GeneralSettingsService } from '../settings/services/general-settings.service';
import {
  resolveWebClientSettings,
  WebClientSettingsService,
  type ActiveWebClientSettings,
  type IceServerConfig,
  type ValidatedWebClientConfig,
  type WebClientSettings,
} from './web-client-settings.service';

export type WebClientConfiguration =
  | { enabled: false }
  | {
      enabled: true;
      serverPublicKey: string;
      gatewayPath: '/api/web-client/socket';
      webrtcEnabled: boolean;
      cameraSupported: true;
      iceServers?: IceServerConfig[];
    };

type WebClientState =
  | { kind: 'disabled' }
  | { kind: 'invalid' }
  | {
      kind: 'enabled';
      config: ValidatedWebClientConfig;
      allowedOriginsSet: ReadonlySet<string>;
    };

// Reads the persisted web client configuration into an in-memory snapshot so
// the WebSocket gateway and session service keep their synchronous contract.
// The snapshot is refreshed at startup, after every web-client settings update,
// and whenever general settings change (for site.frontendUrl origin fallback);
// a database error keeps the previous snapshot instead of degrading service.
@Injectable()
export class WebClientService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(WebClientService.name);
  private state: WebClientState = { kind: 'disabled' };
  private rawSettings?: WebClientSettings;
  private siteFrontendUrl = '';
  private hasSiteFrontendUrl = false;
  private unsubscribeGeneral?: () => void;
  private unsubscribeSettings?: () => void;
  private inFlightRefresh?: Promise<void>;
  private refreshPending = false;
  private settingsGen = 0;
  private siteGen = 0;

  constructor(
    private readonly settings: WebClientSettingsService,
    @Optional()
    private readonly generalSettings?: GeneralSettingsService,
  ) {}

  async onModuleInit(): Promise<void> {
    this.unsubscribeSettings?.();
    this.unsubscribeSettings = this.settings.onSettingsCommitted?.(
      (committed, siteFallback) => {
        this.applyWebClientSettings(committed, siteFallback);
      },
    );
    this.unsubscribeGeneral?.();
    this.unsubscribeGeneral = this.generalSettings?.onSettingsUpdated(
      (changedKeys, snapshot) => {
        if (changedKeys && !changedKeys.includes('site')) return;
        if (snapshot?.site && typeof snapshot.site.frontendUrl === 'string') {
          this.applySiteFrontendUrl(snapshot.site.frontendUrl);
          if (this.rawSettings) return;
        }
        return this.refresh();
      },
    );
    await this.refresh();
  }

  onModuleDestroy(): void {
    this.unsubscribeSettings?.();
    this.unsubscribeSettings = undefined;
    this.unsubscribeGeneral?.();
    this.unsubscribeGeneral = undefined;
  }

  async refresh(): Promise<void> {
    if (this.inFlightRefresh) {
      this.refreshPending = true;
      return this.inFlightRefresh;
    }
    const run = (async () => {
      try {
        do {
          this.refreshPending = false;
          await this.runSingleRefresh();
        } while (this.refreshPending);
      } finally {
        this.inFlightRefresh = undefined;
      }
    })();
    this.inFlightRefresh = run;
    await run;
  }

  /**
   * Immediately apply committed web-client settings without clobbering the
   * independently tracked general site frontend URL.
   */
  applyWebClientSettings(
    committed: WebClientSettings,
    siteFallback?: { frontendUrl: string },
  ): void {
    this.settingsGen += 1;
    this.rawSettings = { ...committed };
    if (!this.hasSiteFrontendUrl && siteFallback) {
      this.siteGen += 1;
      this.siteFrontendUrl = siteFallback.frontendUrl || '';
      this.hasSiteFrontendUrl = true;
    }
    this.recomputeState();
  }

  /**
   * Immediately apply a committed general site frontend URL without requiring
   * an extra database round-trip that could fail on a transient blip.
   */
  applySiteFrontendUrl(frontendUrl: string): void {
    this.siteGen += 1;
    this.siteFrontendUrl = frontendUrl || '';
    this.hasSiteFrontendUrl = true;
    if (this.rawSettings) {
      this.recomputeState();
    }
  }

  private async runSingleRefresh(): Promise<void> {
    const startSettingsGen = this.settingsGen;
    const startSiteGen = this.siteGen;
    let settings: ActiveWebClientSettings;
    try {
      settings = await this.settings.getActiveConfig();
    } catch (error) {
      this.logger.warn(`Unable to load web client settings: ${String(error)}`);
      return;
    }
    if (startSettingsGen === this.settingsGen) {
      this.settingsGen += 1;
      const {
        fallbackSiteFrontendUrl: _ignored,
        siteFrontendUrlFailed: _ignoredFailed,
        ...raw
      } = settings;
      this.rawSettings = raw;
    }
    if (startSiteGen === this.siteGen && !settings.siteFrontendUrlFailed) {
      this.siteGen += 1;
      this.siteFrontendUrl = settings.fallbackSiteFrontendUrl ?? '';
      this.hasSiteFrontendUrl = true;
    }
    this.recomputeState();
  }

  private recomputeState(): void {
    const settings = this.rawSettings;
    if (!settings || !settings.enabled) {
      this.state = { kind: 'disabled' };
      return;
    }
    try {
      const config = resolveWebClientSettings(
        settings,
        this.hasSiteFrontendUrl ? this.siteFrontendUrl : undefined,
      );
      if (config) {
        this.state = {
          kind: 'enabled',
          config,
          allowedOriginsSet: new Set(config.allowedOrigins),
        };
      } else {
        this.state = { kind: 'disabled' };
      }
    } catch {
      this.state = { kind: 'invalid' };
    }
  }

  getConfiguration(): WebClientConfiguration {
    if (this.state.kind === 'invalid') return this.unavailable();
    if (this.state.kind === 'disabled') return { enabled: false };
    const { serverPublicKey, webrtcEnabled, iceServers } = this.state.config;
    return {
      enabled: true,
      serverPublicKey,
      gatewayPath: '/api/web-client/socket',
      webrtcEnabled,
      cameraSupported: true,
      // Only transmit TURN/STUN credentials to authorized clients when WebRTC
      // P2P acceleration is explicitly enabled by the administrator.
      ...(webrtcEnabled && iceServers.length > 0 ? { iceServers } : {}),
    };
  }

  isWebRtcEnabled(): boolean {
    return this.state.kind === 'enabled' && this.state.config.webrtcEnabled;
  }

  getAllowedOrigins(): ReadonlySet<string> {
    this.requireConfiguration();
    if (this.state.kind !== 'enabled') return this.unavailable();
    return this.state.allowedOriginsSet;
  }

  isOriginAllowed(origin: string | undefined): boolean {
    return (
      this.state.kind === 'enabled' &&
      typeof origin === 'string' &&
      this.state.allowedOriginsSet.has(origin)
    );
  }

  getUpstream(phase: 'rendezvous' | 'relay'): string {
    this.requireConfiguration();
    if (this.state.kind !== 'enabled') return this.unavailable();
    const { config } = this.state;
    return phase === 'rendezvous' ? config.idServerUrl : config.relayServerUrl;
  }

  requireConfiguration(): Extract<WebClientConfiguration, { enabled: true }> {
    const configuration = this.getConfiguration();
    if (!configuration.enabled) return this.unavailable();
    return configuration;
  }

  private unavailable(): never {
    throw new ServiceUnavailableException(
      'Web client configuration is unavailable',
    );
  }
}
