import {
  Injectable,
  Logger,
  UnauthorizedException,
  BadRequestException,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { authenticator } from 'otplib';
import { User, UserStatus } from '../../user/entities/user.entity';
import { LoginDto, DeviceInfoDto } from '../dto/auth.dto';
import { LoginResponse } from '../../../common/interfaces';
import { LoginSessionService } from './login-session.service';
import { AuthUserHelper } from './auth-user.helper';
import { AuthLoginHelper, LoginContext } from './auth-login.helper';
import { errorTrace } from '../../../common/logging/error-trace';
import { logSafe } from '../../../common/logging/log-safe';

@Injectable()
export class AuthTfaService {
  private readonly logger = new Logger(AuthTfaService.name);

  constructor(
    @InjectRepository(User)
    private userRepository: Repository<User>,
    private readonly loginSessionService: LoginSessionService,
    private readonly authUserHelper: AuthUserHelper,
    private readonly authLoginHelper: AuthLoginHelper,
  ) {}

  verifyTfaCode(secret: string, code: string): boolean {
    try {
      return authenticator.verify({
        secret,
        token: code,
      });
    } catch (error) {
      this.logger.error('TFA verification failed', errorTrace(error));
      return false;
    }
  }

  async setupTfa(
    userGuid: string,
    currentCode?: string,
  ): Promise<{ secret: string; otpauth_url: string }> {
    const user = await this.authUserHelper.findByGuid(userGuid, {
      withTfaSecret: true,
      withThirdAuthType: false,
      withAvatar: false,
    });

    if (!user) {
      throw new NotFoundException('User does not exist');
    }

    const userInfo = user.getUserInfo();
    const isEnforced = !!userInfo?.other?.tfa_enforce;

    if (user.tfaSecret) {
      if (!isEnforced) {
        throw new BadRequestException(
          '2FA is already enabled; disable it first to set it up again',
        );
      }

      if (!currentCode) {
        throw new BadRequestException(
          '2FA is enabled and enforced; the current verification code is required to reset it',
        );
      }

      const isValid = this.verifyTfaCode(user.tfaSecret, currentCode);
      if (!isValid) {
        this.logger.warn(
          `TFA reset rejected: wrong current code for ${logSafe(user.username)}`,
        );
        throw new UnauthorizedException(
          'Current verification code is incorrect',
        );
      }
    }

    const secret = authenticator.generateSecret();
    const otpauthUrl = authenticator.keyuri(user.username, 'RustDesk', secret);

    userInfo.other = userInfo.other || {};
    userInfo.other.tfa_pending_secret = secret;
    user.setUserInfo(userInfo);

    await this.userRepository.save(user);

    return {
      secret,
      otpauth_url: otpauthUrl,
    };
  }

  async verifyAndBindTfa(
    userGuid: string,
    code: string,
  ): Promise<{ message: string }> {
    const user = await this.authUserHelper.findByGuid(userGuid, {
      withTfaSecret: true,
      withThirdAuthType: false,
      withAvatar: false,
    });

    if (!user) {
      throw new NotFoundException('User does not exist');
    }

    const userInfo = user.getUserInfo();
    const isEnforced = !!userInfo?.other?.tfa_enforce;

    if (user.tfaSecret && !isEnforced) {
      throw new BadRequestException('2FA already enabled');
    }

    const other = userInfo.other || {};
    const pendingSecret = other.tfa_pending_secret as string | undefined;

    if (!pendingSecret) {
      throw new BadRequestException(
        'Please call the setup endpoint to generate a 2FA secret first',
      );
    }

    const isValid = this.verifyTfaCode(pendingSecret, code);
    if (!isValid) {
      this.logger.warn(
        `TFA binding rejected: wrong code for ${logSafe(user.username)}`,
      );
      throw new UnauthorizedException(
        'Incorrect verification code, please try again',
      );
    }

    user.tfaSecret = pendingSecret;

    delete other.tfa_pending_secret;
    userInfo.other = other;
    user.setUserInfo(userInfo);

    await this.userRepository.save(user);
    this.logger.log(`TFA enabled for user ${logSafe(user.username)}`);

    return { message: '2FA bound successfully' };
  }

  async disableTfa(
    userGuid: string,
    code: string,
  ): Promise<{ message: string }> {
    const user = await this.authUserHelper.findByGuid(userGuid, {
      withTfaSecret: true,
      withThirdAuthType: false,
      withAvatar: false,
    });

    if (!user) {
      throw new NotFoundException('User does not exist');
    }

    if (!user.tfaSecret) {
      throw new BadRequestException('2FA is not enabled');
    }

    const userInfo = user.getUserInfo();
    if (userInfo?.other?.tfa_enforce) {
      throw new BadRequestException(
        'The administrator requires 2FA to be enabled; it cannot be disabled',
      );
    }

    const isValid = this.verifyTfaCode(user.tfaSecret, code);
    if (!isValid) {
      this.logger.warn(
        `TFA disable rejected: wrong code for ${logSafe(user.username)}`,
      );
      throw new UnauthorizedException('Incorrect verification code');
    }

    user.tfaSecret = '';
    await this.userRepository.save(user);
    this.logger.log(`TFA disabled for user ${logSafe(user.username)}`);

    return { message: '2FA disabled' };
  }

  /**
   * Generate a TOTP secret for a user who has tfa_enforce but no 2FA configured.
   * Called during login to let the user set up TOTP before entering the console.
   */
  async setupEnforcedTfa(
    user: User,
  ): Promise<{ secret: string; otpauth_url: string }> {
    const userInfo = user.getUserInfo();
    const secret = authenticator.generateSecret();
    const otpauthUrl = authenticator.keyuri(user.username, 'RustDesk', secret);

    userInfo.other = userInfo.other || {};
    userInfo.other.tfa_pending_secret = secret;
    user.setUserInfo(userInfo);

    await this.userRepository.update(
      { guid: user.guid },
      { info: user.info },
    );

    return {
      secret,
      otpauth_url: otpauthUrl,
    };
  }

  /**
   * Verify the TOTP code during the enforce_tfa_setup login flow.
   * On success, binds the TOTP secret and completes the login.
   */
  async handleEnforceTfaSetupVerify(
    secret: string,
    code: string,
    context: LoginContext,
    deviceInfo?: DeviceInfoDto,
  ): Promise<LoginResponse> {
    const session = await this.loginSessionService.findByGuid(secret, {
      method: 'enforce_tfa_setup',
      used: false,
      checkExpiry: true,
    });

    if (!session) {
      throw new UnauthorizedException({
        error: 'Login session expired or invalid, please log in again',
      });
    }

    const user = await this.authUserHelper.findByGuid(session.userGuid, {
      withTfaSecret: true,
      withPassword: true,
    });

    if (!user) {
      throw new UnauthorizedException({ error: 'User does not exist' });
    }

    const userInfo = user.getUserInfo();
    const pendingSecret = userInfo.other?.tfa_pending_secret as
      | string
      | undefined;

    if (!pendingSecret) {
      throw new UnauthorizedException({
        error: 'No pending 2FA setup found, please log in again',
      });
    }

    const isValid = this.verifyTfaCode(pendingSecret, code);
    if (!isValid) {
      this.logger.warn(
        `Enforce TFA setup rejected: wrong code for ${logSafe(user.username)}`,
      );
      throw new UnauthorizedException(
        'Incorrect verification code, please try again',
      );
    }

    user.tfaSecret = pendingSecret;
    userInfo.other = userInfo.other || {};
    delete userInfo.other.tfa_pending_secret;
    user.setUserInfo(userInfo);
    await this.userRepository.save(user);
    this.logger.log(
      `TFA enabled via enforce setup for user ${logSafe(user.username)}`,
    );

    return this.authLoginHelper.completeLogin({
      user,
      session,
      context,
      deviceInfo,
      successMessage: `User ${logSafe(user.username)} completed enforced TFA setup and logged in`,
    });
  }

  /**
   * Handle TFA login (second step)
   * Verifies the TFA code submitted by the user and completes the login flow
   *
   * @param loginDto Login info
   * @param context Login context (collection of callbacks)
   * @returns Login response
   */
  async handleTfaLogin(
    loginDto: LoginDto,
    context: LoginContext,
  ): Promise<LoginResponse> {
    const { username, tfaCode, secret, id, uuid, deviceInfo } = loginDto;

    if (!tfaCode || !secret) {
      throw new BadRequestException({
        error: 'Two-factor authentication parameters are incomplete',
      });
    }

    const session = await this.loginSessionService.findByGuid(secret, {
      used: false,
      checkExpiry: true,
    });

    if (
      !session ||
      (session.method !== 'tfa' &&
        session.method !== 'passkey_tfa' &&
        session.method !== 'enforce_tfa_setup')
    ) {
      throw new UnauthorizedException({
        error: 'Login session expired or invalid, please log in again',
      });
    }

    const user = await this.authUserHelper.findByGuid(session.userGuid, {
      withTfaSecret: true,
      withPassword: true,
    });

    if (!user) {
      throw new UnauthorizedException({ error: 'User does not exist' });
    }

    // The administrator can require email verification. Do not let a stale
    // TOTP/Passkey challenge complete the login and bypass that policy.
    if (user.getUserInfo().email_verification) {
      throw new UnauthorizedException({
        error:
          'Email verification is required for this account, please log in again',
      });
    }

    if (username && user.username !== username && user.email !== username) {
      throw new UnauthorizedException({ error: 'User info mismatch' });
    }

    if (session.method === 'enforce_tfa_setup') {
      const userInfo = user.getUserInfo();
      const pendingSecret = userInfo.other?.tfa_pending_secret as
        | string
        | undefined;

      if (!pendingSecret) {
        throw new UnauthorizedException({
          error: 'No pending 2FA setup found, please log in again',
        });
      }

      const isValidTfa = this.verifyTfaCode(pendingSecret, tfaCode);
      if (!isValidTfa) {
        this.logger.warn(
          `Enforce TFA setup rejected: wrong code for ${logSafe(user.username)}`,
        );
        throw new UnauthorizedException({
          error: 'Incorrect two-factor authentication code',
        });
      }

      user.tfaSecret = pendingSecret;
      userInfo.other = userInfo.other || {};
      delete userInfo.other.tfa_pending_secret;
      user.setUserInfo(userInfo);
      await this.userRepository.save(user);
      this.logger.log(
        `TFA enabled via enforce setup for user ${logSafe(user.username)}`,
      );

      if (user.status === UserStatus.DISABLED) {
        this.logger.warn(
          `Login refused: account disabled ${logSafe(user.username)}`,
        );
        throw new UnauthorizedException({ error: 'Account has been disabled' });
      }

      return this.authLoginHelper.completeLogin({
        user,
        session,
        context,
        deviceId: id,
        deviceUuid: uuid,
        deviceInfo,
        successMessage: `User ${logSafe(user.username)} completed enforced TFA setup and logged in`,
      });
    }

    if (!user.tfaSecret) {
      throw new UnauthorizedException({
        error: 'Two-factor authentication parameters are invalid',
      });
    }

    const isValidTfa = this.verifyTfaCode(user.tfaSecret, tfaCode);
    if (!isValidTfa) {
      this.logger.warn(
        `Login failed: wrong TFA code for ${logSafe(user.username)}`,
      );
      throw new UnauthorizedException({
        error: 'Incorrect two-factor authentication code',
      });
    }

    if (user.status === UserStatus.DISABLED) {
      this.logger.warn(
        `Login refused: account disabled ${logSafe(user.username)}`,
      );
      throw new UnauthorizedException({ error: 'Account has been disabled' });
    }

    return this.authLoginHelper.completeLogin({
      user,
      session,
      context,
      deviceId: id,
      deviceUuid: uuid,
      deviceInfo,
      successMessage: `User ${logSafe(user.username)} TFA authentication succeeded, logged in`,
    });
  }
}
