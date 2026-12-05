import 'reflect-metadata';
import { UnauthorizedException } from '@nestjs/common';
import { authenticator } from 'otplib';
import { DataSource, Repository } from 'typeorm';
import { AuthTfaService } from './auth-tfa.service';
import { AuthLoginHelper } from './auth-login.helper';
import { AuthUserHelper } from './auth-user.helper';
import { LoginSessionService } from './login-session.service';
import { LoginSession } from '../entities/login-session.entity';
import { User, UserStatus } from '../../user/entities/user.entity';
import { UserToken } from '../../user/entities/user-token.entity';
import { UserGroup } from '../../user-group/entities/user-group.entity';
import { Strategy } from '../../strategy/entities/strategy.entity';
import { AddressBook } from '../../address-book/entities/address-book.entity';
import { AddressBookPeer } from '../../address-book/entities/address-book-peer.entity';
import { AddressBookPeerTag } from '../../address-book/entities/address-book-peer-tag.entity';
import { AddressBookRule } from '../../address-book/entities/address-book-rule.entity';
import { AddressBookTag } from '../../address-book/entities/address-book-tag.entity';

jest.mock('uuid', () => {
  const cryptoModule =
    jest.requireActual<typeof import('node:crypto')>('node:crypto');
  return { v4: cryptoModule.randomUUID };
});

describe('TOTP verification with a Passkey 2FA session', () => {
  let dataSource: DataSource;
  let userRepository: Repository<User>;
  let sessionRepository: Repository<LoginSession>;
  let service: AuthTfaService;

  beforeAll(async () => {
    dataSource = new DataSource({
      type: 'sqlite',
      database: ':memory:',
      dropSchema: true,
      synchronize: true,
      logging: false,
      entities: [
        UserGroup,
        User,
        UserToken,
        LoginSession,
        Strategy,
        AddressBook,
        AddressBookPeer,
        AddressBookTag,
        AddressBookPeerTag,
        AddressBookRule,
      ],
    });
    await dataSource.initialize();

    userRepository = dataSource.getRepository(User);
    sessionRepository = dataSource.getRepository(LoginSession);

    const loginSessionService = new LoginSessionService(sessionRepository);
    const authUserHelper = new AuthUserHelper(userRepository);
    const authLoginHelper = new AuthLoginHelper(loginSessionService);

    service = new AuthTfaService(
      userRepository,
      loginSessionService,
      authUserHelper,
      authLoginHelper,
    );
  });

  afterAll(async () => {
    if (dataSource.isInitialized) {
      await dataSource.destroy();
    }
  });

  it('accepts a valid TOTP code for a passkey_tfa session', async () => {
    const secret = authenticator.generateSecret();
    const user = new User();
    user.guid = 'user-passkey-tfa';
    user.username = 'passkey-tfa-user';
    user.status = UserStatus.ACTIVE;
    user.isAdmin = false;
    user.password = 'hashed-password';
    user.tfaSecret = secret;
    user.info = null as unknown as string;
    await userRepository.save(user);

    const session = await sessionRepository.save(
      sessionRepository.create({
        guid: 'passkey-tfa-session',
        userGuid: user.guid,
        method: 'passkey_tfa',
        code: 'webauthn-challenge',
        expiresAt: new Date(Date.now() + 5 * 60 * 1000),
        used: false,
      }),
    );

    const response = await service.handleTfaLogin(
      {
        username: user.username,
        tfaCode: authenticator.generate(secret),
        secret: session.guid,
      },
      {
        generateToken: () => Promise.resolve('access-token'),
        createOrUpdateDevice: () => Promise.resolve(),
        buildUserPayload: (u) => ({
          guid: u.guid,
          name: u.username,
          status: u.status,
          is_admin: u.isAdmin,
        }),
      },
    );

    expect(response).toMatchObject({
      type: 'access_token',
      access_token: 'access-token',
    });

    const usedSession = await sessionRepository.findOneBy({
      guid: session.guid,
    });
    expect(usedSession?.used).toBe(true);
  });

  it('rejects TOTP when the administrator requires email verification', async () => {
    const secret = authenticator.generateSecret();
    const user = new User();
    user.guid = 'user-email-required';
    user.username = 'email-required-user';
    user.status = UserStatus.ACTIVE;
    user.isAdmin = false;
    user.password = 'hashed-password';
    user.tfaSecret = secret;
    user.info = JSON.stringify({ email_verification: true, other: {} });
    await userRepository.save(user);

    const session = await sessionRepository.save(
      sessionRepository.create({
        guid: 'email-required-session',
        userGuid: user.guid,
        method: 'passkey_tfa',
        code: 'webauthn-challenge',
        expiresAt: new Date(Date.now() + 5 * 60 * 1000),
        used: false,
      }),
    );

    await expect(
      service.handleTfaLogin(
        {
          username: user.username,
          tfaCode: authenticator.generate(secret),
          secret: session.guid,
        },
        {
          generateToken: () => Promise.resolve('access-token'),
          createOrUpdateDevice: () => Promise.resolve(),
          buildUserPayload: (u) => ({
            guid: u.guid,
            name: u.username,
            status: u.status,
            is_admin: u.isAdmin,
          }),
        },
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    const unusedSession = await sessionRepository.findOneBy({
      guid: session.guid,
    });
    expect(unusedSession?.used).toBe(false);
  });
});
