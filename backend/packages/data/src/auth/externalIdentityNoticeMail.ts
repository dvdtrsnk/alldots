import type { PoolClient } from "pg";
import { runAfterCommit } from "../db/pool.js";
import { describeMailFailure } from "../mail/describeMailFailure.js";
import { renderAuthMail, type RenderedAuthMail } from "./authMailCatalog.js";
import type { ExternalSignInProvider } from "./externalSignInStatesStore.js";
import { logger } from "./logger.js";
import type { UserRow } from "./types.js";

/** A sign-in method was added to or removed from the account. */
export type ExternalIdentityNoticeKind = "externalIdentityLinked" | "externalIdentityUnlinked";

export interface SendExternalIdentityNoticeInput {
  to: string;
  kind: ExternalIdentityNoticeKind;
  provider: ExternalSignInProvider;
  /** An unknown value renders English. */
  locale: string;
}

/** Implemented by `NodemailerPasswordResetMailer`: the notices go out through the password reset's mailer. */
export interface ExternalIdentityNoticeMailer {
  sendExternalIdentityNotice(input: SendExternalIdentityNoticeInput): Promise<void>;
}

/** The product name the notice shows for a provider; the same in every language. */
const PROVIDER_PRODUCT_NAMES: Readonly<Record<ExternalSignInProvider, string>> = {
  google: "Google",
  microsoft: "Microsoft",
  apple: "Apple",
};

export function renderExternalIdentityNotice(
  input: Pick<SendExternalIdentityNoticeInput, "kind" | "provider" | "locale">,
  escapeHtml: (value: string) => string,
): Promise<RenderedAuthMail> {
  return renderAuthMail(input.kind, input.locale, { provider: PROVIDER_PRODUCT_NAMES[input.provider] }, escapeHtml);
}

/**
 * Tells the account's address about a link or an unlink once the enclosing `withTransaction` commits; a rollback sends
 * nothing. The send is not awaited, so it never changes the answer: a failure is only logged, with the user id and
 * `describeMailFailure` (an SMTP refusal can echo the recipient address, so the error object is never logged).
 */
export function sendExternalIdentityNoticeAfterCommit(
  client: PoolClient,
  mailer: ExternalIdentityNoticeMailer,
  notice: {
    kind: ExternalIdentityNoticeKind;
    provider: ExternalSignInProvider;
    user: Pick<UserRow, "id" | "email" | "locale">;
  },
): void {
  runAfterCommit(client, () => {
    void mailer
      .sendExternalIdentityNotice({
        to: notice.user.email,
        kind: notice.kind,
        provider: notice.provider,
        locale: notice.user.locale,
      })
      .catch((err: unknown) => {
        logger.error(
          { userId: notice.user.id, kind: notice.kind, err: describeMailFailure(err) },
          "external_identity_notice_failed",
        );
      });
  });
}
