import 'reflect-metadata';
import { Repository } from 'typeorm';
import { AuthPasskeyService } from './auth-passkey.service';
import { AuthTokenService } from './auth-token.service';
import { AuthDeviceService } from './auth-device.service';
import { LoginSessionService } from './login-session.service';
import { AuthUserHelper } from './auth-user.helper';
import { AuthResponseHelper } from './auth-response.helper';
import { AuthLoginHelper } from './auth-login.helper';
import { WebAuthnConfigService } from './webauthn-config.service';
import { User } from '../../user/entities/user.entity';
import { PasskeyCredential } from '../entities/passkey-credential.entity';

jest.mock('uuid', () => {
  const cryptoModule =
    jest.requireActual<typeof import('node:crypto')>('node:crypto');
  return { v4: cryptoModule.randomUUID };
});

function makeUser(tfaSecret: string): User {
  const user = new User();
  user.guid = 'user-guid';
  user.username = 'alice';
  user.tfaSecret = tfaSecret;
  return user;
}

const buildUserPayload = (user: User) => ({
  guid: user.guid,
  name: user.username,
  status: 1,
  is_admin: false,
});

describe('AuthPasskeyService.initiatePasskeyTfa response', () => {
  let fallbackEnabled: boolean;
  let service: AuthPasskeyService;

  beforeEach(() => {
    fallbackEnabled = true;

    const credentialRepository = {
      find: jest.fn().mockResolvedValue([
        {
          credentialId: 'credential-id',
          transports: null,
        },
      ]),
    } as unknown as Repository<PasskeyCredential>;

    const loginSessionService = {
      createSession: jest.fn().mockResolvedValue({ guid: 'session-guid' }),
    } as unknown as LoginSessionService;

    const configService = {
      getConfig: jest.fn().mockResolvedValue({
        enabled: true,
        rpId: 'localhost',
        rpName: 'RustDesk Console',
        rpOrigins: ['http://localhost:3000'],
      }),
      isPasskeyTfaTotpFallbackEnabled: jest
        .fn()
        .mockImplementation(() => Promise.resolve(fallbackEnabled)),
    } as unknown as WebAuthnConfigService;

    service = new AuthPasskeyService(
      credentialRepository,
      {} as Repository<User>,
      configService,
      {} as AuthTokenService,
      {} as AuthDeviceService,
      loginSessionService,
      {} as AuthUserHelper,
      {} as AuthResponseHelper,
      {} as AuthLoginHelper,
    );
  });

  it('returns a RustDesk-client-compatible TFA response when TOTP fallback is available', async () => {
    const response = await service.initiatePasskeyTfa(
      makeUser('TOTP-SECRET'),
      buildUserPayload,
    );

    expect(response).toMatchObject({
      type: 'email_check',
      tfa_type: 'tfa_check',
      secret: 'session-guid',
      tfa_fallback_available: true,
    });
    expect(response.passkey_options).toBeDefined();
  });

  it('keeps passkey_check when the user has no TOTP secret', async () => {
    const response = await service.initiatePasskeyTfa(
      makeUser(''),
      buildUserPayload,
    );

    expect(response).toMatchObject({
      type: 'passkey_check',
      secret: 'session-guid',
      tfa_fallback_available: false,
    });
    expect(response.tfa_type).toBeUndefined();
  });

  it('keeps passkey_check when the administrator disables TOTP fallback', async () => {
    fallbackEnabled = false;

    const response = await service.initiatePasskeyTfa(
      makeUser('TOTP-SECRET'),
      buildUserPayload,
    );

    expect(response).toMatchObject({
      type: 'passkey_check',
      secret: 'session-guid',
      tfa_fallback_available: false,
    });
    expect(response.tfa_type).toBeUndefined();
  });
});
