import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { User } from '../../user/entities/user.entity';
import { LoginResponse } from '../../../common/interfaces';
import {
  DEFAULT_TFA_METHOD_ORDER,
  TFA_LOGIN_SESSION_EXPIRY_MINUTES,
  TFA_METHOD_VALUES,
  TfaMethod,
} from '../auth.constants';
import { DeviceInfoDto } from '../dto/auth.dto';
import { EmailService } from '../../email/email.service';
import { AuthEmailService } from './auth-email.service';
import { AuthPasskeyService } from './auth-passkey.service';
import { AuthResponseHelper } from './auth-response.helper';
import { AuthUserHelper } from './auth-user.helper';
import { LoginSessionService } from './login-session.service';
import { WebAuthnConfigService } from './webauthn-config.service';
import { logSafe } from '../../../common/logging/log-safe';

/** Resolved two-factor requirement for the current login attempt */
export interface MfaRequirement {
  /** Available methods in the user's preferred order */
  methods: TfaMethod[];
  /** Method selected for this device (the first one the device supports) */
  selected: TfaMethod;
  /** Whether the request comes from the native RustDesk client */
  isClient: boolean;
}

function isTfaMethod(value: unknown): value is TfaMethod {
  return typeof value === 'string' && TFA_METHOD_VALUES.includes(value);
}

/**
 * Multi-factor authentication coordinator
 *
 * Unifies Passkey, TOTP, and email verification behind a single user-defined
 * preference order. Browsers receive every available method and can switch
 * between them; the native RustDesk client receives the first method it
 * supports (it cannot use Passkey and cannot switch methods).
 */
@Injectable()
export class AuthMfaService {
  private readonly logger = new Logger(AuthMfaService.name);

  constructor(
    @InjectRepository(User)
    private readonly userRepository: Repository<User>,
    private readonly emailService: AuthEmailService,
    private readonly mailService: EmailService,
    private readonly passkeyService: AuthPasskeyService,
    private readonly webAuthnConfig: WebAuthnConfigService,
    private readonly loginSessionService: LoginSessionService,
    private readonly authUserHelper: AuthUserHelper,
    private readonly authResponseHelper: AuthResponseHelper,
  ) {}

  /**
   * Resolve which second factor (if any) the user must complete.
   * Returns null when the user has no second factor configured.
   */
  async getRequirement(
    user: User,
    deviceInfo?: DeviceInfoDto,
  ): Promise<MfaRequirement | null> {
    const methods = await this.getAvailableMethods(user);
    if (methods.length === 0) {
      // Do not silently bypass a configured Passkey second factor when the
      // feature itself is unavailable (for example WebAuthn was disabled).
      const userInfo = user.getUserInfo();
      if (
        userInfo.other?.passkey_tfa_enabled &&
        (await this.passkeyService.hasCredentials(user.guid))
      ) {
        throw new UnauthorizedException({
          error:
            'Passkey two-factor authentication is enabled for this account, but Passkey is currently unavailable. Please contact your administrator.',
        });
      }
      if (
        userInfo.email_verification ||
        userInfo.other?.tfa_email_enabled === true
      ) {
        throw new UnauthorizedException({
          error:
            'Email verification is enabled for this account, but email delivery is currently unavailable. Please contact your administrator.',
        });
      }
      return null;
    }

    // "Require Email Verification" is an administrator policy: keep it as a
    // mandatory step even if the user preferenced another method.
    if (user.getUserInfo().email_verification) {
      if (!methods.includes(TfaMethod.EMAIL)) {
        throw new UnauthorizedException({
          error:
            'Email verification is required for this account, but email delivery is currently unavailable. Please contact your administrator.',
        });
      }
      return {
        methods: [TfaMethod.EMAIL],
        selected: TfaMethod.EMAIL,
        isClient: deviceInfo?.type === 'client',
      };
    }

    const isClient = deviceInfo?.type === 'client';
    const supported = isClient
      ? methods.filter((method) => method !== TfaMethod.PASSKEY)
      : methods;

    if (supported.length === 0) {
      throw new UnauthorizedException({
        error:
          'Passkey verification is required for this account, but the RustDesk client does not support Passkey. Please sign in via the web console or configure another two-factor method.',
      });
    }

    return { methods, selected: supported[0], isClient };
  }

  /**
   * Start the selected second factor and return the login response.
   * For browsers the response also carries the full ordered method list so
   * the login page can offer the other methods.
   */
  async initiate(
    user: User,
    requirement: MfaRequirement,
  ): Promise<LoginResponse> {
    return this.createChallenge(user, requirement);
  }

  /**
   * Switch the pending login to another available method.
   * The existing session proves the password step already succeeded.
   */
  async select(
    secret: string,
    method: TfaMethod,
    deviceInfo?: DeviceInfoDto,
  ): Promise<LoginResponse> {
    const session = await this.loginSessionService.findByGuid(secret, {
      used: false,
      checkExpiry: true,
    });

    if (!session) {
      throw new UnauthorizedException({
        error: 'Login session expired or invalid, please log in again',
      });
    }

    if (
      session.method !== 'tfa' &&
      session.method !== 'passkey_tfa' &&
      session.method !== 'email'
    ) {
      throw new UnauthorizedException({
        error: 'Login session is not a two-factor session',
      });
    }

    const user = await this.authUserHelper.findByGuid(session.userGuid, {
      withTfaSecret: true,
      withPassword: true,
    });

    if (!user) {
      throw new UnauthorizedException({ error: 'User does not exist' });
    }

    const requirement = await this.getRequirement(user, deviceInfo);
    if (!requirement || !requirement.methods.includes(method)) {
      throw new BadRequestException({
        error: 'Two-factor authentication method is not available',
      });
    }

    if (requirement.isClient && method === TfaMethod.PASSKEY) {
      throw new BadRequestException({
        error: 'Passkey verification is not supported by the RustDesk client',
      });
    }

    // Build the replacement challenge first. Sending the email code may fail
    // before a new session exists, which keeps the parent session usable so
    // the browser can continue with TOTP or Passkey instead.
    const response = await this.createChallenge(
      user,
      { ...requirement, selected: method },
      { deleteExisting: false },
    );

    // Claim the parent session atomically. A session revoked by a password
    // reset (or already consumed by a concurrent request) cannot be replayed.
    try {
      await this.loginSessionService.markSessionUsed(session);
    } catch (error) {
      if (response.secret) {
        await this.loginSessionService.deleteSession(response.secret);
      }
      throw error;
    }

    return response;
  }

  /**
   * Persist the user's preferred method order.
   * Only methods currently available to the user are stored; the rest keep
   * their default relative order.
   */
  async savePreference(
    userGuid: string,
    order: TfaMethod[],
    emailEnabled?: boolean,
  ): Promise<{ message: string }> {
    const user = await this.authUserHelper.findByGuid(userGuid, {
      withTfaSecret: true,
    });
    if (!user) {
      throw new NotFoundException('User does not exist');
    }

    const userInfo = user.getUserInfo();
    if (emailEnabled !== undefined) {
      if (emailEnabled) {
        if (!user.email) {
          throw new BadRequestException(
            'This account has no email address, so email verification cannot be enabled.',
          );
        }
        if (!(await this.mailService.isEnabled())) {
          throw new BadRequestException(
            'Email delivery is not configured, so email verification cannot be enabled.',
          );
        }
      } else if (userInfo.email_verification) {
        throw new BadRequestException(
          'The administrator requires email verification; it cannot be disabled.',
        );
      }

      userInfo.other = userInfo.other || {};
      userInfo.other.tfa_email_enabled = emailEnabled;
      user.setUserInfo(userInfo);
    }

    const available = await this.getAvailableMethods(user);
    const availableSet = new Set(available);
    const normalized: TfaMethod[] = [];
    for (const method of order) {
      if (availableSet.has(method) && !normalized.includes(method)) {
        normalized.push(method);
      }
    }
    for (const method of DEFAULT_TFA_METHOD_ORDER) {
      if (availableSet.has(method) && !normalized.includes(method)) {
        normalized.push(method);
      }
    }

    const updatedInfo = user.getUserInfo();
    updatedInfo.other = updatedInfo.other || {};
    updatedInfo.other.tfa_order = normalized;
    user.setUserInfo(updatedInfo);
    await this.userRepository.save(user);

    this.logger.log(
      `User ${logSafe(user.username)} updated 2FA preference: ${normalized.join(
        ', ',
      )}`,
    );

    return { message: 'Two-factor authentication preference updated' };
  }

  /**
   * Available methods in the user's preferred order.
   */
  async getAvailableMethods(user: User): Promise<TfaMethod[]> {
    const userInfo = user.getUserInfo();
    const available: TfaMethod[] = [];

    if (
      userInfo.other?.passkey_tfa_enabled &&
      (await this.passkeyService.hasCredentials(user.guid)) &&
      (await this.webAuthnConfig.isEnabled())
    ) {
      available.push(TfaMethod.PASSKEY);
    }
    if (user.tfaSecret) {
      available.push(TfaMethod.TOTP);
    }
    if (
      user.email &&
      (userInfo.email_verification ||
        userInfo.other?.tfa_email_enabled === true) &&
      (await this.mailService.isEnabled())
    ) {
      available.push(TfaMethod.EMAIL);
    }

    return this.applyPreference(user, available);
  }

  private applyPreference(user: User, available: TfaMethod[]): TfaMethod[] {
    const stored: unknown = user.getUserInfo().other?.tfa_order;
    const preference: TfaMethod[] = [];
    if (Array.isArray(stored)) {
      for (const value of stored) {
        if (isTfaMethod(value)) {
          preference.push(value);
        }
      }
    }

    const ordered: TfaMethod[] = [];
    for (const method of [...preference, ...DEFAULT_TFA_METHOD_ORDER]) {
      if (available.includes(method) && !ordered.includes(method)) {
        ordered.push(method);
      }
    }
    return ordered;
  }

  private async createChallenge(
    user: User,
    requirement: MfaRequirement,
    options: { deleteExisting?: boolean } = {},
  ): Promise<LoginResponse> {
    const { methods, selected, isClient } = requirement;
    const buildUserPayload = (target: User) =>
      this.authResponseHelper.buildUserPayload(target);

    if (selected === TfaMethod.EMAIL) {
      let response: LoginResponse;
      try {
        response = await this.emailService.initiateEmailVerification(
          user,
          buildUserPayload,
          { deleteExisting: options.deleteExisting },
        );
      } catch (error) {
        // If email delivery fails but the account has another method, keep
        // the pending login usable by offering that method instead.
        if (!user.getUserInfo().email_verification) {
          const fallbackMethods = methods.filter(
            (method) => method !== TfaMethod.EMAIL,
          );
          const fallback = fallbackMethods.find(
            (method) => !isClient || method !== TfaMethod.PASSKEY,
          );
          if (fallback) {
            this.logger.warn(
              `Email delivery failed for ${logSafe(
                user.username,
              )}; falling back to ${fallback}`,
            );
            return this.createChallenge(
              user,
              { ...requirement, methods: fallbackMethods, selected: fallback },
              options,
            );
          }
        }
        throw error;
      }

      if (!isClient) {
        response.tfa_methods = methods;
      }
      this.logger.log(
        `User ${logSafe(
          user.username,
        )} login requires email verification; available methods: ${methods.join(
          ', ',
        )}`,
      );
      return response;
    }

    const passkeyOptions =
      selected === TfaMethod.PASSKEY
        ? await this.passkeyService.buildPasskeyTfaOptions(user)
        : null;

    const session = await this.loginSessionService.createSession({
      userGuid: user.guid,
      // A passkey_tfa session keeps the WebAuthn challenge; TOTP uses a
      // plain tfa session and the same TOTP handler accepts both.
      method: passkeyOptions ? 'passkey_tfa' : 'tfa',
      code: passkeyOptions?.challenge,
      expiryMinutes: TFA_LOGIN_SESSION_EXPIRY_MINUTES,
      deleteExisting: options.deleteExisting ?? true,
    });

    const response: LoginResponse = {
      type: selected === TfaMethod.PASSKEY ? 'passkey_check' : 'email_check',
      secret: session.guid,
      user: buildUserPayload(user),
      ...(isClient ? {} : { tfa_methods: methods }),
    };

    if (selected === TfaMethod.PASSKEY && passkeyOptions) {
      response.passkey_options = passkeyOptions;
    }
    if (selected === TfaMethod.TOTP) {
      response.tfa_type = 'tfa_check';
    }

    this.logger.log(
      `User ${logSafe(
        user.username,
      )} login requires ${selected} two-factor authentication; available methods: ${methods.join(
        ', ',
      )}`,
    );

    return response;
  }
}
