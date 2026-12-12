/**
 * The public surface of accounts, sessions, passwords and external sign-in, re-exported as a whole by the package's
 * `index.ts`.
 */
export * from "./types.js";
export * from "./passwordHash.js";
export * from "./token.js";
export * from "./locales.js";
export * from "./usersStore.js";
export * from "./sessionsStore.js";
export * from "./userAgentDevice.js";
export * from "./loginAttemptsStore.js";
export * from "./emailNormalization.js";
// Explicit so `DISPLAY_NAME_MAX_LENGTH` stays out of the frozen public surface (`publicSurface.test.ts`).
export { normalizeDisplayName } from "./displayName.js";
export * from "./loginLockout.js";
export * from "./authActions.js";
export * from "./nativeBridge.js";
export * from "./passwordResetStore.js";
export * from "./passwordResetMail.js";
export type {
  ExternalIdentityNoticeKind,
  ExternalIdentityNoticeMailer,
  SendExternalIdentityNoticeInput,
} from "./externalIdentityNoticeMail.js";
// Explicit so `PASSWORD_RESET_REQUEST_MIN_DURATION_MS` stays out of the frozen public surface.
export {
  PASSWORD_RESET_TOKEN_TTL_SECONDS,
  PASSWORD_RESET_RATE_LIMIT_WINDOW_SECONDS,
  PASSWORD_RESET_MAX_REQUESTS_PER_WINDOW,
  requestPasswordReset,
  resetPassword,
  type RequestPasswordResetInput,
  type ResetPasswordInput,
} from "./passwordResetActions.js";
// Explicit so `lockPasswordHash` stays out of the frozen public surface.
export { changePassword, type ChangePasswordInput } from "./passwordChangeActions.js";
export { PasswordAlreadySetError, setPassword, type SetPasswordInput } from "./passwordSetActions.js";
export {
  confirmEmailChange,
  EmailChangeTokenInvalidError,
  requestEmailChange,
  type EmailChangeMailer,
  type RequestEmailChangeInput,
  type SendEmailChangeConfirmationInput,
  type SendEmailChangedNoticeInput,
} from "./emailChangeActions.js";
export * from "./signInMethodsActions.js";
export * from "./externalSignInActions.js";
export { appleNativeFullName, type AppleNativeAnswer } from "./appleNativeSignIn.js";
export {
  createAppleTokenRevoker,
  unconfiguredAppleTokenRevoker,
  type AppleTokenRevoker,
} from "./appleTokenRevocation.js";
