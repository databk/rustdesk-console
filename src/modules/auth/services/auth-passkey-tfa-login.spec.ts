import 'reflect-metadata';
import * as bcrypt from 'bcryptjs';
import { UnauthorizedException } from '@nestjs/common';
import { Repository } from 'typeorm';
import { AuthService } from './auth.service';
import { AuthTokenService } from './auth-token.service';
import { AuthTfaService } from './auth-tfa.service';
import { AuthEmailService } from './auth-email.service';
import { AuthDeviceService } from './auth-device.service';
import { AuthPasskeyService } from './auth-passkey.service';
import { AuthUserHelper } from './auth-user.helper';
import { AuthResponseHelper } from './auth-response.helper';
import { LoginSessionService } from './login-session.service';
import { LdapService } from '../../ldap/ldap.service';
import { UserGroupService } from '../../user-group/user-group.service';
import { User, UserStatus } from '../../user/entities/user.entity';

jest.mock('uuid', () => {
  const cryptoModule =
    jest.requireActual<typeof import('node:crypto')>('node:crypto');
  return { v4: cryptoModule.randomUUID };
});

const PASSWORD = 'correct-password';

function makeUser(tfaSecret: string): User {
  const user = new User();
  user.guid = 'user-guid';
  user.username = 'alice';
  user.password = bcrypt.hashSync(PASSWORD, 4);
  user.status = UserStatus.ACTIVE;
  user.isAdmin = false;
  user.tfaSecret = tfaSecret;
  user.info = JSON.stringify({
    email_verification: false,
    other: { passkey_tfa_enabled: true },
  });
  return user;
}

describe('AuthService Passkey TFA login flow', () => {
  let service: AuthService;
  let authUserHelper: { findByUsernameOrEmail: jest.Mock };
  let passkeyService: {
    hasCredentials: jest.Mock;
    isTotpFallbackAvailable: jest.Mock;
    initiatePasskeyTfa: jest.Mock;
  };
  let tfaService: { handleTfaLogin: jest.Mock };
  let loginSessionService: { findByGuid: jest.Mock };
  let ldapService: { isLinkedLdapUser: jest.Mock; isEnabled: jest.Mock };

  beforeEach(() => {
    authUserHelper = {
      findByUsernameOrEmail: jest.fn().mockResolvedValue(makeUser('TOTP')),
    };
    passkeyService = {
      hasCredentials: jest.fn().mockResolvedValue(true),
      isTotpFallbackAvailable: jest.fn().mockResolvedValue(true),
      initiatePasskeyTfa: jest.fn().mockResolvedValue({
        type: 'email_check',
        tfa_type: 'tfa_check',
        tfa_fallback_available: true,
      }),
    };
    tfaService = {
      handleTfaLogin: jest.fn().mockResolvedValue({
        type: 'access_token',
        access_token: 'token',
      }),
    };
    loginSessionService = {
      findByGuid: jest.fn().mockResolvedValue({
        guid: 'session-guid',
        userGuid: 'user-guid',
        method: 'passkey_tfa',
        used: false,
      }),
    };
    ldapService = {
      isLinkedLdapUser: jest.fn().mockResolvedValue(false),
      isEnabled: jest.fn().mockResolvedValue(false),
    };

    service = new AuthService(
      {} as Repository<User>,
      {} as AuthTokenService,
      tfaService as unknown as AuthTfaService,
      {} as AuthEmailService,
      {} as AuthDeviceService,
      passkeyService as unknown as AuthPasskeyService,
      ldapService as unknown as LdapService,
      {} as UserGroupService,
      authUserHelper as unknown as AuthUserHelper,
      {
        buildUserPayload: jest.fn().mockReturnValue({
          guid: 'user-guid',
          name: 'alice',
          status: 1,
          is_admin: false,
        }),
      } as unknown as AuthResponseHelper,
      loginSessionService as unknown as LoginSessionService,
    );
  });

  it('returns the combined Passkey/TOTP response to browser clients', async () => {
    const response = await service.login({
      username: 'alice',
      password: PASSWORD,
      deviceInfo: { type: 'browser' },
    });

    expect(response).toMatchObject({
      type: 'email_check',
      tfa_type: 'tfa_check',
      tfa_fallback_available: true,
    });
    expect(passkeyService.isTotpFallbackAvailable).not.toHaveBeenCalled();
    expect(passkeyService.initiatePasskeyTfa).toHaveBeenCalledTimes(1);
  });

  it('returns a clear error to the native client when no TOTP fallback exists', async () => {
    passkeyService.isTotpFallbackAvailable.mockResolvedValue(false);

    await expect(
      service.login({
        username: 'alice',
        password: PASSWORD,
        deviceInfo: { type: 'client' },
      }),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    expect(passkeyService.initiatePasskeyTfa).not.toHaveBeenCalled();
  });

  it('lets the native client use TOTP when fallback is enabled', async () => {
    await service.login({
      username: 'alice',
      password: PASSWORD,
      deviceInfo: { type: 'client' },
    });

    expect(passkeyService.isTotpFallbackAvailable).toHaveBeenCalledTimes(1);
    expect(passkeyService.initiatePasskeyTfa).toHaveBeenCalledTimes(1);
  });

  it('routes a passkey_tfa session to the TFA handler', async () => {
    const response = await service.login({
      type: 'email_code',
      username: 'alice',
      secret: 'session-guid',
      tfaCode: '123456',
      deviceInfo: { type: 'client' },
    });

    expect(tfaService.handleTfaLogin).toHaveBeenCalledTimes(1);
    expect(response).toMatchObject({
      type: 'access_token',
      access_token: 'token',
    });
  });
});
