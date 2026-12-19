import { UserInfo } from '../../modules/user/entities/user.entity';
import type { TfaMethod } from '../../modules/auth/auth.constants';
import type { PublicKeyCredentialRequestOptionsJSON } from '@simplewebauthn/types';

/**
 * Login response interface
 * Defines the data structure returned after a successful login
 * Applies to all authentication methods (password login, TFA, email verification code, OIDC, Passkey, etc.)
 */
export interface LoginResponse {
  /** Access token, returned only on successful login */
  access_token?: string;
  /** Response type, identifies the state of the login flow */
  type: string;
  /** Two-factor authentication type, returned only when TFA is required */
  tfa_type?: string;
  /** Login session identifier (UUID), returned by the server when a second verification step is required and echoed back by the client in subsequent requests to track one login */
  secret?: string;
  /** Passkey authentication options, returned only when Passkey verification is required, for the browser to call navigator.credentials.get() */
  passkey_options?: PublicKeyCredentialRequestOptionsJSON;
  /**
   * Available two-factor methods in the user's preferred order.
   * Returned to browsers only; the native client receives a single method it supports.
   */
  tfa_methods?: TfaMethod[];
  /** TOTP secret for enforce_tfa_setup flow (QR code setup during login) */
  tfa_setup_secret?: string;
  /** OTP auth URL for enforce_tfa_setup flow (QR code setup during login) */
  tfa_setup_otpauth_url?: string;
  /** User info */
  user?: {
    /** Stable database identifier */
    guid: string;
    /** Username */
    name: string;
    /** Display name */
    display_name?: string;
    /** Avatar URL */
    avatar?: string;
    /** Email address */
    email?: string;
    /** User note */
    note?: string;
    /** User status */
    status: number;
    /** User info settings */
    info?: UserInfo;
    /** Whether the user is an administrator */
    is_admin: boolean;
    /** Third-party authentication type */
    third_auth_type?: string;
    /** Whether TOTP 2FA is enabled (returned only when the server has loaded the TFA secret field) */
    tfa_enabled?: boolean;
    /** Whether a local password is set (returned only when the server has loaded the password field) */
    has_password?: boolean;
  };
}
