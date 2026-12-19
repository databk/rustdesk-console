import 'reflect-metadata';
import * as bcrypt from 'bcryptjs';
import { UnauthorizedException } from '@nestjs/common';
import { Repository } from 'typeorm';
import { AuthService } from './auth.service';
import { AuthTokenService } from './auth-token.service';
import { AuthTfaService } from './auth-tfa.service';
import { AuthEmailService } from './auth-email.service';
import { AuthDeviceService } from './auth-device.service';
import { AuthMfaService, MfaRequirement } from './auth-mfa.service';
import { AuthUserHelper } from './auth-user.helper';
import { AuthResponseHelper } from './auth-response.helper';
import { LoginSessionService } from './login-session.service';
import { LdapService } from '../../ldap/ldap.service';
import { UserGroupService } from '../../user-group/user-group.service';
import { User, UserStatus } from '../../user/entities/user.entity';
import { TfaMethod } from '../auth.constants';

jest.mock('uuid', () => {
  const cryptoModule =
    jest.requireActual<typeof import('node:crypto')>('node:crypto');
  return { v4: cryptoModule.randomUUID };
});

const PASSWORD = 'correct-password';

function makeUser(info: Record<string, unknown> = {}): User {
  const user = new User();
  user.guid = 'user-guid';
  user.username = 'alice';
  user.password = bcrypt.hashSync(PASSWORD, 4);
  user.status = UserStatus.ACTIVE;
  user.isAdmin = false;
  user.tfaSecret = 'TOTP-SECRET';
  user.info = JSON.stringify({
    email_verification: false,
    other: {},
    ...info,
  });
  return user;
}

describe('AuthService second-factor delegation', () => {
  let service: AuthService;
  let authUserHelper: { findByUsernameOrEmail: jest.Mock };
  let mfaService: { getRequirement: jest.Mock; initiate: jest.Mock };
  let tfaService: { handleTfaLogin: jest.Mock; setupEnforcedTfa: jest.Mock };
  let tokenService: { generateToken: jest.Mock };
  let loginSessionService: { findByGuid: jest.Mock; createSession: jest.Mock };
  let ldapService: { isLinkedLdapUser: jest.Mock; isEnabled: jest.Mock };

  beforeEach(() => {
    authUserHelper = {
      findByUsernameOrEmail: jest.fn().mockResolvedValue(makeUser()),
    };
    mfaService = {
      getRequirement: jest.fn().mockResolvedValue(null),
      initiate: jest.fn().mockResolvedValue({
        type: 'email_check',
        tfa_type: 'tfa_check',
        secret: 'session-guid',
        tfa_methods: [TfaMethod.TOTP],
      }),
    };
    tfaService = {
      handleTfaLogin: jest.fn().mockResolvedValue({
        type: 'access_token',
        access_token: 'token',
      }),
      setupEnforcedTfa: jest.fn().mockResolvedValue({
        secret: 'test-secret',
        otpauth_url: 'otpauth://totp/test',
      }),
    };
    tokenService = {
      generateToken: jest.fn().mockResolvedValue('access-token'),
    };
    loginSessionService = {
      createSession: jest.fn().mockResolvedValue({ guid: 'session-guid' }),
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
      tokenService as unknown as AuthTokenService,
      tfaService as unknown as AuthTfaService,
      {} as AuthEmailService,
      {} as AuthDeviceService,
      mfaService as unknown as AuthMfaService,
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

  it('delegates to the unified MFA flow when a method is available', async () => {
    const requirement: MfaRequirement = {
      methods: [TfaMethod.TOTP],
      selected: TfaMethod.TOTP,
      isClient: false,
    };
    mfaService.getRequirement.mockResolvedValue(requirement);

    const response = await service.login({
      username: 'alice',
      password: PASSWORD,
      deviceInfo: { type: 'browser' },
    });

    expect(mfaService.getRequirement).toHaveBeenCalledWith(expect.anything(), {
      type: 'browser',
    });
    expect(mfaService.initiate).toHaveBeenCalledWith(
      expect.anything(),
      requirement,
    );
    expect(response).toMatchObject({
      type: 'email_check',
      tfa_type: 'tfa_check',
      tfa_methods: [TfaMethod.TOTP],
    });
  });

  it('propagates the client-only-passkey error from the MFA coordinator', async () => {
    mfaService.getRequirement.mockRejectedValue(
      new UnauthorizedException('client cannot use passkey'),
    );

    await expect(
      service.login({
        username: 'alice',
        password: PASSWORD,
        deviceInfo: { type: 'client' },
      }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(mfaService.initiate).not.toHaveBeenCalled();
  });

  it('returns enforce_tfa_setup when 2FA is enforced but not configured', async () => {
    authUserHelper.findByUsernameOrEmail.mockResolvedValue(
      makeUser({ other: { tfa_enforce: true } }),
    );

    const response = await service.login({
      username: 'alice',
      password: PASSWORD,
      deviceInfo: { type: 'browser' },
    });

    expect(response).toMatchObject({ type: 'enforce_tfa_setup' });
    expect(mfaService.initiate).not.toHaveBeenCalled();
  });

  it('issues a token when no second factor is required', async () => {
    const response = await service.login({
      username: 'alice',
      password: PASSWORD,
      deviceInfo: { type: 'browser' },
    });

    expect(response).toMatchObject({
      type: 'access_token',
      access_token: 'access-token',
    });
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
