import 'reflect-metadata';
import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import { Repository } from 'typeorm';
import { AuthMfaService, MfaRequirement } from './auth-mfa.service';
import { AuthEmailService } from './auth-email.service';
import { AuthPasskeyService } from './auth-passkey.service';
import { AuthResponseHelper } from './auth-response.helper';
import { AuthUserHelper } from './auth-user.helper';
import { LoginSessionService } from './login-session.service';
import { WebAuthnConfigService } from './webauthn-config.service';
import { User, UserStatus } from '../../user/entities/user.entity';
import { EmailService } from '../../email/email.service';
import { TfaMethod } from '../auth.constants';

jest.mock('uuid', () => {
  const cryptoModule =
    jest.requireActual<typeof import('node:crypto')>('node:crypto');
  return { v4: cryptoModule.randomUUID };
});

function makeUser(info: Record<string, unknown> = {}, tfaSecret = ''): User {
  const user = new User();
  user.guid = 'user-guid';
  user.username = 'alice';
  user.email = 'alice@example.com';
  user.status = UserStatus.ACTIVE;
  user.tfaSecret = tfaSecret;
  user.info = JSON.stringify({
    email_verification: false,
    other: {},
    ...info,
  });
  return user;
}

describe('AuthMfaService', () => {
  let service: AuthMfaService;
  let userRepository: { save: jest.Mock };
  let emailService: { initiateEmailVerification: jest.Mock };
  let mailService: { isEnabled: jest.Mock };
  let passkeyService: {
    hasCredentials: jest.Mock;
    buildPasskeyTfaOptions: jest.Mock;
  };
  let webAuthnConfig: { isEnabled: jest.Mock };
  let loginSessionService: {
    createSession: jest.Mock;
    findByGuid: jest.Mock;
    markSessionUsed: jest.Mock;
    deleteSession: jest.Mock;
  };
  let authUserHelper: { findByGuid: jest.Mock };

  beforeEach(() => {
    userRepository = { save: jest.fn().mockResolvedValue(undefined) };
    emailService = {
      initiateEmailVerification: jest.fn().mockResolvedValue({
        type: 'email_check',
        tfa_type: 'email_check',
        secret: 'email-session',
        user: { guid: 'user-guid', name: 'alice' },
      }),
    };
    mailService = { isEnabled: jest.fn().mockResolvedValue(true) };
    passkeyService = {
      hasCredentials: jest.fn().mockResolvedValue(true),
      buildPasskeyTfaOptions: jest
        .fn()
        .mockResolvedValue({ challenge: 'webauthn-challenge' }),
    };
    webAuthnConfig = { isEnabled: jest.fn().mockResolvedValue(true) };
    loginSessionService = {
      createSession: jest.fn().mockResolvedValue({ guid: 'session-guid' }),
      findByGuid: jest.fn().mockResolvedValue({
        guid: 'session-guid',
        userGuid: 'user-guid',
        method: 'passkey_tfa',
        used: false,
      }),
      markSessionUsed: jest.fn().mockResolvedValue(undefined),
      deleteSession: jest.fn().mockResolvedValue(undefined),
    };
    authUserHelper = { findByGuid: jest.fn() };

    service = new AuthMfaService(
      userRepository as unknown as Repository<User>,
      emailService as unknown as AuthEmailService,
      mailService as unknown as EmailService,
      passkeyService as unknown as AuthPasskeyService,
      webAuthnConfig as unknown as WebAuthnConfigService,
      loginSessionService as unknown as LoginSessionService,
      authUserHelper as unknown as AuthUserHelper,
      {
        buildUserPayload: jest.fn().mockImplementation((user: User) => ({
          guid: user.guid,
          name: user.username,
          email: user.email,
          status: user.status,
          is_admin: false,
        })),
      } as unknown as AuthResponseHelper,
    );
  });

  describe('getAvailableMethods', () => {
    it('lists configured methods in the default order', async () => {
      const user = makeUser(
        {
          email_verification: true,
          other: { passkey_tfa_enabled: true },
        },
        'TOTP-SECRET',
      );

      await expect(service.getAvailableMethods(user)).resolves.toEqual([
        TfaMethod.PASSKEY,
        TfaMethod.TOTP,
        TfaMethod.EMAIL,
      ]);
    });

    it('applies the stored preference and ignores unavailable methods', async () => {
      const user = makeUser(
        {
          other: { passkey_tfa_enabled: true, tfa_order: ['email', 'totp'] },
        },
        'TOTP-SECRET',
      );

      await expect(service.getAvailableMethods(user)).resolves.toEqual([
        TfaMethod.TOTP,
        TfaMethod.PASSKEY,
      ]);
    });

    it('drops passkey when WebAuthn is disabled', async () => {
      webAuthnConfig.isEnabled.mockResolvedValue(false);
      const user = makeUser(
        {
          email_verification: true,
          other: { passkey_tfa_enabled: true },
        },
        'TOTP-SECRET',
      );

      await expect(service.getAvailableMethods(user)).resolves.toEqual([
        TfaMethod.TOTP,
        TfaMethod.EMAIL,
      ]);
    });

    it('offers email to any user who opted in and has an email address', async () => {
      const user = makeUser({ other: { tfa_email_enabled: true } });

      await expect(service.getAvailableMethods(user)).resolves.toEqual([
        TfaMethod.EMAIL,
      ]);
    });

    it('does not offer email when SMTP is disabled', async () => {
      mailService.isEnabled.mockResolvedValue(false);
      const user = makeUser({ other: { tfa_email_enabled: true } });

      await expect(service.getAvailableMethods(user)).resolves.toEqual([]);
    });
  });

  describe('getRequirement', () => {
    it('selects the first method for browsers', async () => {
      const user = makeUser(
        { other: { passkey_tfa_enabled: true } },
        'TOTP-SECRET',
      );

      await expect(
        service.getRequirement(user, { type: 'browser' }),
      ).resolves.toEqual({
        methods: [TfaMethod.PASSKEY, TfaMethod.TOTP],
        selected: TfaMethod.PASSKEY,
        isClient: false,
      } satisfies MfaRequirement);
    });

    it('skips passkey for the native client', async () => {
      const user = makeUser(
        { other: { passkey_tfa_enabled: true } },
        'TOTP-SECRET',
      );

      const requirement = await service.getRequirement(user, {
        type: 'client',
      });

      expect(requirement).toMatchObject({
        selected: TfaMethod.TOTP,
        isClient: true,
      });
    });

    it('rejects the native client when only passkey is available', async () => {
      const user = makeUser({ other: { passkey_tfa_enabled: true } });

      await expect(
        service.getRequirement(user, { type: 'client' }),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    });

    it('returns null when no method is configured', async () => {
      await expect(
        service.getRequirement(makeUser(), { type: 'browser' }),
      ).resolves.toBeNull();
    });

    it('does not bypass passkey when WebAuthn is disabled', async () => {
      webAuthnConfig.isEnabled.mockResolvedValue(false);
      const user = makeUser({ other: { passkey_tfa_enabled: true } });

      await expect(
        service.getRequirement(user, { type: 'browser' }),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    });

    it('keeps administrator-required email verification mandatory', async () => {
      const user = makeUser(
        {
          email_verification: true,
          other: { passkey_tfa_enabled: true, tfa_order: ['passkey', 'email'] },
        },
        'TOTP-SECRET',
      );

      await expect(
        service.getRequirement(user, { type: 'browser' }),
      ).resolves.toEqual({
        methods: [TfaMethod.EMAIL],
        selected: TfaMethod.EMAIL,
        isClient: false,
      });
    });

    it('fails closed when required email delivery is unavailable', async () => {
      mailService.isEnabled.mockResolvedValue(false);
      const user = makeUser({ email_verification: true });

      await expect(
        service.getRequirement(user, { type: 'browser' }),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    });

    it('does not skip an opted-in email factor when delivery fails', async () => {
      mailService.isEnabled.mockResolvedValue(false);
      const user = makeUser({ other: { tfa_email_enabled: true } });

      await expect(
        service.getRequirement(user, { type: 'browser' }),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    });
  });

  describe('initiate', () => {
    it('returns passkey options and the ordered method list for browsers', async () => {
      const user = makeUser(
        {
          other: { passkey_tfa_enabled: true },
        },
        'TOTP-SECRET',
      );
      const requirement = (await service.getRequirement(user, {
        type: 'browser',
      }))!;

      const response = await service.initiate(user, requirement);

      expect(response).toMatchObject({
        type: 'passkey_check',
        secret: 'session-guid',
        tfa_methods: [TfaMethod.PASSKEY, TfaMethod.TOTP],
      });
      expect(response.passkey_options).toEqual({
        challenge: 'webauthn-challenge',
      });
      expect(loginSessionService.createSession).toHaveBeenCalledWith(
        expect.objectContaining({ method: 'passkey_tfa' }),
      );
    });

    it('uses a plain TFA session when TOTP is selected', async () => {
      const user = makeUser(
        {
          other: { passkey_tfa_enabled: true, tfa_order: ['totp', 'passkey'] },
        },
        'TOTP-SECRET',
      );
      const requirement = (await service.getRequirement(user, {
        type: 'browser',
      }))!;

      const response = await service.initiate(user, requirement);

      expect(response).toMatchObject({
        type: 'email_check',
        tfa_type: 'tfa_check',
        tfa_methods: [TfaMethod.TOTP, TfaMethod.PASSKEY],
      });
      expect(response.passkey_options).toBeUndefined();
      expect(loginSessionService.createSession).toHaveBeenCalledWith(
        expect.objectContaining({ method: 'tfa', code: undefined }),
      );
    });

    it('sends an email code when email is selected', async () => {
      const user = makeUser({ email_verification: true });
      const requirement = (await service.getRequirement(user, {
        type: 'browser',
      }))!;

      const response = await service.initiate(user, requirement);

      expect(emailService.initiateEmailVerification).toHaveBeenCalledTimes(1);
      expect(response).toMatchObject({
        type: 'email_check',
        tfa_type: 'email_check',
        tfa_methods: [TfaMethod.EMAIL],
      });
    });

    it('hides method metadata from the native client', async () => {
      const user = makeUser({}, 'TOTP-SECRET');
      const requirement = (await service.getRequirement(user, {
        type: 'client',
      }))!;

      const response = await service.initiate(user, requirement);

      expect(response).toMatchObject({
        type: 'email_check',
        tfa_type: 'tfa_check',
        secret: 'session-guid',
      });
      expect(response.tfa_methods).toBeUndefined();
    });
  });

  describe('select', () => {
    it('switches a pending login to another available method', async () => {
      const user = makeUser({}, 'TOTP-SECRET');
      authUserHelper.findByGuid.mockResolvedValue(user);

      const response = await service.select('session-guid', TfaMethod.TOTP, {
        type: 'browser',
      });

      expect(response).toMatchObject({
        type: 'email_check',
        tfa_type: 'tfa_check',
        tfa_methods: [TfaMethod.TOTP],
      });
    });

    it('rejects a method that is not available', async () => {
      const user = makeUser({}, 'TOTP-SECRET');
      authUserHelper.findByGuid.mockResolvedValue(user);

      await expect(
        service.select('session-guid', TfaMethod.PASSKEY, {
          type: 'browser',
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('rejects an expired session', async () => {
      loginSessionService.findByGuid.mockResolvedValue(null);

      await expect(
        service.select('session-guid', TfaMethod.TOTP, { type: 'browser' }),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    });

    it('rejects sessions that are not part of a login flow', async () => {
      loginSessionService.findByGuid.mockResolvedValue({
        guid: 'session-guid',
        userGuid: 'user-guid',
        method: 'passkey_reg',
        used: false,
      });

      await expect(
        service.select('session-guid', TfaMethod.TOTP, { type: 'browser' }),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    });

    it('claims the parent session and rolls back a revoked switch', async () => {
      const user = makeUser({}, 'TOTP-SECRET');
      authUserHelper.findByGuid.mockResolvedValue(user);
      loginSessionService.findByGuid.mockResolvedValue({
        guid: 'parent-session',
        userGuid: 'user-guid',
        method: 'tfa',
        used: false,
      });
      loginSessionService.createSession.mockResolvedValue({
        guid: 'new-session',
      });
      loginSessionService.markSessionUsed.mockRejectedValue(
        new UnauthorizedException('already revoked'),
      );

      await expect(
        service.select('parent-session', TfaMethod.TOTP, { type: 'browser' }),
      ).rejects.toBeInstanceOf(UnauthorizedException);

      expect(loginSessionService.markSessionUsed).toHaveBeenCalledWith(
        expect.objectContaining({ guid: 'parent-session' }),
      );
      expect(loginSessionService.deleteSession).toHaveBeenCalledWith(
        'new-session',
      );
    });

    it('keeps the parent session usable when email delivery fails', async () => {
      const user = makeUser({ other: { tfa_email_enabled: true } });
      authUserHelper.findByGuid.mockResolvedValue(user);
      emailService.initiateEmailVerification.mockRejectedValue(
        new BadRequestException('smtp down'),
      );

      await expect(
        service.select('session-guid', TfaMethod.EMAIL, { type: 'browser' }),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(loginSessionService.markSessionUsed).not.toHaveBeenCalled();
      expect(loginSessionService.createSession).not.toHaveBeenCalled();
    });

    it('falls back to another method when email delivery fails', async () => {
      const user = makeUser(
        { other: { tfa_email_enabled: true } },
        'TOTP-SECRET',
      );
      authUserHelper.findByGuid.mockResolvedValue(user);
      emailService.initiateEmailVerification.mockRejectedValue(
        new BadRequestException('smtp down'),
      );

      const response = await service.select('session-guid', TfaMethod.EMAIL, {
        type: 'browser',
      });

      expect(response).toMatchObject({
        type: 'email_check',
        tfa_type: 'tfa_check',
        tfa_methods: [TfaMethod.TOTP],
      });
      expect(loginSessionService.markSessionUsed).toHaveBeenCalledTimes(1);
    });
  });

  describe('savePreference', () => {
    it('stores the available methods in the requested order', async () => {
      const user = makeUser(
        {
          email_verification: true,
          other: { passkey_tfa_enabled: true },
        },
        'TOTP-SECRET',
      );
      authUserHelper.findByGuid.mockResolvedValue(user);

      await service.savePreference('user-guid', [
        TfaMethod.TOTP,
        TfaMethod.PASSKEY,
      ]);

      const saved = userRepository.save.mock.calls[0][0] as User;
      expect(
        (JSON.parse(saved.info) as { other: { tfa_order: TfaMethod[] } }).other
          .tfa_order,
      ).toEqual([TfaMethod.TOTP, TfaMethod.PASSKEY, TfaMethod.EMAIL]);
    });

    it('ignores methods the user does not have', async () => {
      const user = makeUser({}, 'TOTP-SECRET');
      authUserHelper.findByGuid.mockResolvedValue(user);

      await service.savePreference('user-guid', [
        TfaMethod.PASSKEY,
        TfaMethod.TOTP,
      ]);

      const saved = userRepository.save.mock.calls[0][0] as User;
      expect(
        (JSON.parse(saved.info) as { other: { tfa_order: TfaMethod[] } }).other
          .tfa_order,
      ).toEqual([TfaMethod.TOTP]);
    });

    it('enables email as an opt-in method', async () => {
      const user = makeUser({}, 'TOTP-SECRET');
      authUserHelper.findByGuid.mockResolvedValue(user);

      await service.savePreference(
        'user-guid',
        [TfaMethod.TOTP, TfaMethod.EMAIL],
        true,
      );

      const saved = userRepository.save.mock.calls[0][0] as User;
      const info = JSON.parse(saved.info) as {
        other: { tfa_order: TfaMethod[]; tfa_email_enabled: boolean };
      };
      expect(info.other.tfa_email_enabled).toBe(true);
      expect(info.other.tfa_order).toEqual([TfaMethod.TOTP, TfaMethod.EMAIL]);
    });

    it('rejects enabling email without SMTP', async () => {
      mailService.isEnabled.mockResolvedValue(false);
      const user = makeUser({}, 'TOTP-SECRET');
      authUserHelper.findByGuid.mockResolvedValue(user);

      await expect(
        service.savePreference('user-guid', [TfaMethod.TOTP], true),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('rejects disabling administrator-required email verification', async () => {
      const user = makeUser({ email_verification: true }, 'TOTP-SECRET');
      authUserHelper.findByGuid.mockResolvedValue(user);

      await expect(
        service.savePreference('user-guid', [TfaMethod.TOTP], false),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });
});
