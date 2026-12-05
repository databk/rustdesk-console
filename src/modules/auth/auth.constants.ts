/**
 * Auth module constants
 * Centralizes login-related configuration to avoid magic numbers and scattered string literals
 */

/** JWT token validity period (days) */
export const TOKEN_EXPIRY_DAYS = 30;

/** TFA login session validity period (minutes) */
export const TFA_LOGIN_SESSION_EXPIRY_MINUTES = 5;

/** Email verification code validity period (minutes) */
export const EMAIL_VERIFICATION_CODE_EXPIRY_MINUTES = 5;

/** Passkey session validity period (minutes) */
export const PASSKEY_SESSION_EXPIRY_MINUTES = 5;

/** Password reset token length (bytes; hex-encoded in links) */
export const PASSWORD_RESET_TOKEN_BYTES = 32;

/** Password reset token validity period (minutes) */
export const PASSWORD_RESET_EXPIRY_MINUTES = 30;

/** Default JWT secret (development only; must be overridden via JWT_SECRET in production) */
export const JWT_DEFAULT_SECRET =
  'rustdesk-api-secret-key-change-in-production';

/**
 * Two-factor authentication method
 * Stored in UserInfo.other.tfa_order as the user's preferred order.
 */
export enum TfaMethod {
  /** Passkey / WebAuthn (browser only; the native client cannot use it) */
  PASSKEY = 'passkey',
  /** Time-based one-time password from an authenticator app */
  TOTP = 'totp',
  /** Email verification code */
  EMAIL = 'email',
}

/** List of allowed TFA method values, used by class-validator @IsIn */
export const TFA_METHOD_VALUES: string[] = Object.values(TfaMethod);

/** Default preference order when the user has not chosen one */
export const DEFAULT_TFA_METHOD_ORDER: TfaMethod[] = [
  TfaMethod.PASSKEY,
  TfaMethod.TOTP,
  TfaMethod.EMAIL,
];

/**
 * Login type enum
 * Corresponds to the LoginDto.type field and identifies the login flow requested by the client
 */
export enum LoginType {
  /** Standard username/password login */
  ACCOUNT = 'account',
  /** Phone number login */
  MOBILE = 'mobile',
  /** SMS code login */
  SMS_CODE = 'sms_code',
  /** Email verification code login (second step) */
  EMAIL_CODE = 'email_code',
  /** TFA code login (second step) */
  TFA_CODE = 'tfa_code',
  /** Passkey two-factor authentication check */
  PASSKEY_CHECK = 'passkey_check',
}

/** List of allowed LoginDto.type values, used by class-validator @IsIn */
export const LOGIN_TYPE_VALUES: string[] = Object.values(LoginType);
