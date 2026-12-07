import { IsBoolean, IsString, MaxLength, ValidateIf } from 'class-validator';

const MAX_SETTING_FIELD_LENGTH = 2048;
const MAX_ICE_SERVERS_FIELD_LENGTH = 8192;

/** Validate a field whenever it is present (rejecting `null` with HTTP 400). */
const isDefined = (_obj: unknown, value: unknown): boolean =>
  value !== undefined;

/**
 * Update web client settings DTO
 * All fields are optional; only the provided fields are updated.
 * Cross-field validation (required URLs, key, and origin when enabled) is
 * performed by WebClientSettingsService.
 */
export class UpdateWebClientSettingsDto {
  @ValidateIf(isDefined)
  @IsBoolean()
  enabled?: boolean;

  @ValidateIf(isDefined)
  @IsBoolean()
  webrtcEnabled?: boolean;

  @ValidateIf(isDefined)
  @IsString()
  @MaxLength(MAX_ICE_SERVERS_FIELD_LENGTH)
  iceServers?: string;

  @ValidateIf(isDefined)
  @IsString()
  @MaxLength(MAX_SETTING_FIELD_LENGTH)
  idServerUrl?: string;

  @ValidateIf(isDefined)
  @IsString()
  @MaxLength(MAX_SETTING_FIELD_LENGTH)
  relayServerUrl?: string;

  @ValidateIf(isDefined)
  @IsString()
  @MaxLength(MAX_SETTING_FIELD_LENGTH)
  serverPublicKey?: string;

  @ValidateIf(isDefined)
  @IsString()
  @MaxLength(MAX_SETTING_FIELD_LENGTH)
  allowedOrigin?: string;

  /** @deprecated Legacy upstream override; use idServerUrl directly. */
  @ValidateIf(isDefined)
  @IsString()
  @MaxLength(MAX_SETTING_FIELD_LENGTH)
  idUpstreamUrl?: string;

  /** @deprecated Legacy upstream override; use relayServerUrl directly. */
  @ValidateIf(isDefined)
  @IsString()
  @MaxLength(MAX_SETTING_FIELD_LENGTH)
  relayUpstreamUrl?: string;
}

/**
 * Admin connectivity probe request DTO.
 * Any provided fields override the stored settings for this probe only,
 * letting administrators test draft settings before saving.
 */
export class ProbeWebClientSettingsDto {
  @ValidateIf(isDefined)
  @IsString()
  @MaxLength(MAX_SETTING_FIELD_LENGTH)
  idServerUrl?: string;

  @ValidateIf(isDefined)
  @IsString()
  @MaxLength(MAX_SETTING_FIELD_LENGTH)
  relayServerUrl?: string;

  @ValidateIf(isDefined)
  @IsString()
  @MaxLength(MAX_SETTING_FIELD_LENGTH)
  serverPublicKey?: string;

  @ValidateIf(isDefined)
  @IsString()
  @MaxLength(MAX_SETTING_FIELD_LENGTH)
  allowedOrigin?: string;

  /** @deprecated Legacy upstream override; use idServerUrl directly. */
  @ValidateIf(isDefined)
  @IsString()
  @MaxLength(MAX_SETTING_FIELD_LENGTH)
  idUpstreamUrl?: string;

  /** @deprecated Legacy upstream override; use relayServerUrl directly. */
  @ValidateIf(isDefined)
  @IsString()
  @MaxLength(MAX_SETTING_FIELD_LENGTH)
  relayUpstreamUrl?: string;

  /** When true, also auto-detect local/co-located hbbs/hbbr and id_ed25519.pub. */
  @ValidateIf(isDefined)
  @IsBoolean()
  discoverLocal?: boolean;

  /** Optional Console device UUID to inspect multi-factor target readiness. */
  @ValidateIf(isDefined)
  @IsString()
  @MaxLength(128)
  deviceUuid?: string;
}
