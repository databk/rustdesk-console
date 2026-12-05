import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Min,
  ValidateNested,
} from 'class-validator';

const LANGUAGE_KEY_PATTERN = /^[a-z]{2}-[A-Z]{2}$/;

export class SiteSettingsDto {
  @IsOptional()
  @IsString()
  frontendUrl?: string;

  @IsOptional()
  @IsString()
  backendUrl?: string;
}

export class WebAuthnSettingsDto {
  enabled: boolean;

  rpName?: string;

  passkeyTfaTotpFallback: boolean;
}

export class UpdateWebAuthnSettingsDto {
  @IsBoolean()
  enabled: boolean;

  @IsOptional()
  @IsString()
  rpName?: string;

  @IsOptional()
  @IsBoolean()
  passkeyTfaTotpFallback?: boolean;
}

export class GeneralSettingsDto {
  watermarkEnabled: boolean;
  defaultLanguage: string;
  jwtExpiryDays: number;
  auditRetentionDays: number;
  deviceCloneIsolation: boolean;
  site: SiteSettingsDto;
  webauthn: WebAuthnSettingsDto;
}

export class FrontendSettingsDto {
  watermarkEnabled: boolean;
  defaultLanguage: string;
  webauthnEnabled: boolean;
}

export class UpdateGeneralSettingsDto {
  @IsBoolean()
  watermarkEnabled: boolean;

  @IsOptional()
  @Matches(LANGUAGE_KEY_PATTERN, {
    message:
      'defaultLanguage must be a BCP 47 region tag like en-US, pt-BR, zh-CN',
  })
  defaultLanguage?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  jwtExpiryDays?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  auditRetentionDays?: number;

  @IsOptional()
  @IsBoolean()
  deviceCloneIsolation?: boolean;

  @IsOptional()
  @ValidateNested()
  @Type(() => SiteSettingsDto)
  site?: SiteSettingsDto;

  @IsOptional()
  @ValidateNested()
  @Type(() => UpdateWebAuthnSettingsDto)
  webauthn?: UpdateWebAuthnSettingsDto;
}
