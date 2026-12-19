import {
  Controller,
  Post,
  Delete,
  Get,
  Body,
  Param,
  HttpCode,
  HttpStatus,
  Logger,
  Req,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { AuthService } from './services';
import { AuthTfaService } from './services/auth-tfa.service';
import { AuthPasskeyService } from './services/auth-passkey.service';
import { AuthMfaService } from './services/auth-mfa.service';
import { AuthTokenService } from './services/auth-token.service';
import {
  LoginDto,
  CurrentUserDto,
  LogoutDto,
  SetupTfaDto,
  VerifyTfaDto,
  DisableTfaDto,
  SelectTfaMethodDto,
  UpdateTfaPreferenceDto,
  VerifyEnforceTfaSetupDto,
} from './dto/auth.dto';
import {
  VerifyPasskeyRegistrationDto,
  VerifyPasskeyAuthDto,
  TogglePasskeyTfaDto,
} from './dto/passkey.dto';
import { Public } from './decorators/public.decorator';
import { CurrentUser } from './decorators/current-user.decorator';
import { extractBearerToken } from './auth.utils';
import type { Request } from 'express';
import { RbacAuditService } from '../rbac/services/rbac-audit.service';
import { ConsoleAuditAction } from '../rbac/decorators/console-audit-action.decorator';
import { SkipConsoleAudit } from '../rbac/decorators/skip-console-audit.decorator';

@Controller()
export class AuthController {
  private readonly logger = new Logger(AuthController.name);

  constructor(
    private readonly authService: AuthService,
    private readonly tfaService: AuthTfaService,
    private readonly mfaService: AuthMfaService,
    private readonly passkeyService: AuthPasskeyService,
    private readonly tokenService: AuthTokenService,
    private readonly auditService: RbacAuditService,
  ) {}

  @Public()
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @Post('login')
  @HttpCode(HttpStatus.OK)
  async login(@Body() loginDto: LoginDto) {
    let response: Awaited<ReturnType<AuthService['login']>>;
    try {
      response = await this.authService.login(loginDto);
    } catch (error: unknown) {
      await this.auditService.recordDenied({
        targetType: 'auth',
        action: 'auth.login',
        reason: error instanceof Error ? error.message : String(error),
        afterState: { username: loginDto.username, login_type: loginDto.type },
      });
      throw error;
    }
    try {
      await this.auditService.record({
        actorUserGuid: response.user?.guid ?? null,
        targetType: 'auth',
        targetGuid: response.user?.guid ?? null,
        action: 'auth.login',
        result: 'allowed',
        afterState: { username: loginDto.username, login_type: loginDto.type },
      });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`Unable to persist login audit: ${message}`);
    }
    return response;
  }

  @Post('logout')
  @ConsoleAuditAction('auth.logout', { targetGuidActor: true })
  @HttpCode(HttpStatus.OK)
  async logout(
    @CurrentUser('id') userId: string,
    @Body() logoutDto: LogoutDto,
    @Req() req: Request,
  ) {
    const token = extractBearerToken(req);

    await this.authService.logout(userId, logoutDto, token);
    return { message: 'Logged out successfully' };
  }

  @Post('currentUser')
  @HttpCode(HttpStatus.OK)
  @SkipConsoleAudit()
  async getCurrentUser(
    @CurrentUser('id') userId: string,
    @Body() currentUserDto: CurrentUserDto,
  ): Promise<Record<string, unknown>> {
    return this.authService.getCurrentUser(userId, currentUserDto);
  }

  // ==================== TOTP 2FA ====================

  @Post('2fa/setup')
  @ConsoleAuditAction('auth.2fa.setup', { targetGuidActor: true })
  @HttpCode(HttpStatus.OK)
  async setupTfa(@CurrentUser('id') userId: string, @Body() dto: SetupTfaDto) {
    return this.tfaService.setupTfa(userId, dto.current_code);
  }

  @Post('2fa/verify')
  @ConsoleAuditAction('auth.2fa.verify', { targetGuidActor: true })
  @HttpCode(HttpStatus.OK)
  async verifyAndBindTfa(
    @CurrentUser('id') userId: string,
    @Body() dto: VerifyTfaDto,
  ) {
    return this.tfaService.verifyAndBindTfa(userId, dto.code);
  }

  @Delete('2fa')
  @ConsoleAuditAction('auth.2fa.disable', { targetGuidActor: true })
  @HttpCode(HttpStatus.OK)
  async disableTfa(
    @CurrentUser('id') userId: string,
    @Body() dto: DisableTfaDto,
  ) {
    return this.tfaService.disableTfa(userId, dto.code);
  }

  @Public()
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @Post('2fa/enforce-setup/verify')
  @HttpCode(HttpStatus.OK)
  async verifyEnforceTfaSetup(@Body() dto: VerifyEnforceTfaSetupDto) {
    return this.authService.verifyEnforceTfaSetup(dto.secret, dto.code, dto.deviceInfo);
  }

  // ==================== Unified 2FA methods ====================

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @Post('2fa/select')
  @HttpCode(HttpStatus.OK)
  async selectTfaMethod(@Body() dto: SelectTfaMethodDto) {
    return this.mfaService.select(dto.secret, dto.method, dto.deviceInfo);
  }

  @Post('2fa/preference')
  @ConsoleAuditAction('auth.2fa.preference', { targetGuidActor: true })
  @HttpCode(HttpStatus.OK)
  async updateTfaPreference(
    @CurrentUser('id') userId: string,
    @Body() dto: UpdateTfaPreferenceDto,
  ) {
    return this.mfaService.savePreference(userId, dto.order, dto.email_enabled);
  }

  // ==================== Passkey registration ====================

  @Post('passkey/register/begin')
  @HttpCode(HttpStatus.OK)
  async beginPasskeyRegistration(@CurrentUser('id') userId: string) {
    return this.passkeyService.beginRegistration(userId);
  }

  @Post('passkey/register/verify')
  @ConsoleAuditAction('auth.passkey.register', {
    targetGuidActor: true,
    includeBody: false,
  })
  @HttpCode(HttpStatus.OK)
  async verifyPasskeyRegistration(
    @CurrentUser('id') userId: string,
    @Body() dto: VerifyPasskeyRegistrationDto,
  ) {
    return this.passkeyService.verifyRegistration(
      userId,
      dto.response,
      dto.name,
    );
  }

  // ==================== Passkey passwordless login ====================

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @Post('passkey/auth/begin')
  @HttpCode(HttpStatus.OK)
  async beginPasskeyAuth() {
    return this.passkeyService.beginAuthLogin();
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @Post('passkey/auth/verify')
  @HttpCode(HttpStatus.OK)
  async verifyPasskeyAuth(@Body() dto: VerifyPasskeyAuthDto) {
    let response: Awaited<ReturnType<AuthPasskeyService['verifyAuthLogin']>>;
    try {
      response = await this.passkeyService.verifyAuthLogin(
        dto.secret,
        dto.response,
        dto.id,
        dto.uuid,
        dto.deviceInfo,
      );
    } catch (error: unknown) {
      await this.auditService.recordDenied({
        targetType: 'auth',
        action: 'auth.login',
        reason: error instanceof Error ? error.message : String(error),
        afterState: { login_type: 'passkey' },
      });
      throw error;
    }

    if (response.access_token && response.user?.guid) {
      try {
        await this.auditService.record({
          actorUserGuid: response.user.guid,
          targetType: 'auth',
          targetGuid: response.user.guid,
          action: 'auth.login',
          result: 'allowed',
          afterState: { login_type: 'passkey' },
        });
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        this.logger.warn(`Unable to persist passkey login audit: ${message}`);
      }
    }
    return response;
  }

  // ==================== Passkey credential management ====================

  @Get('passkey/list')
  async listPasskeys(@CurrentUser('id') userId: string) {
    return this.passkeyService.listCredentials(userId);
  }

  @Delete('passkey/:guid')
  @ConsoleAuditAction('auth.passkey.delete', {
    targetType: 'auth_passkey',
    targetGuidParam: 'guid',
  })
  @HttpCode(HttpStatus.OK)
  async deletePasskey(
    @CurrentUser('id') userId: string,
    @Param('guid') guid: string,
  ) {
    await this.passkeyService.deleteCredential(userId, guid);
    return { message: 'Credential deleted' };
  }

  // ==================== Passkey two-factor authentication ====================

  @Post('passkey/tfa')
  @ConsoleAuditAction('auth.passkey.tfa_update', { targetGuidActor: true })
  @HttpCode(HttpStatus.OK)
  async togglePasskeyTfa(
    @CurrentUser('id') userId: string,
    @Body() dto: TogglePasskeyTfaDto,
  ) {
    return this.passkeyService.setPasskeyTfaEnabled(userId, dto.enabled);
  }

  // ==================== Login session management ====================

  @Get('sessions')
  async listSessions(@CurrentUser('id') userId: string) {
    const sessions = await this.tokenService.listSessions(userId);
    return sessions;
  }

  @Delete('sessions/:jti')
  @ConsoleAuditAction('auth.session.revoke', {
    targetType: 'auth_session',
    targetGuidParam: 'jti',
  })
  @HttpCode(HttpStatus.OK)
  async revokeSession(
    @CurrentUser('id') userId: string,
    @Param('jti') jti: string,
  ) {
    await this.tokenService.revokeSession(userId, jti);
    return { message: 'Session revoked' };
  }
}
