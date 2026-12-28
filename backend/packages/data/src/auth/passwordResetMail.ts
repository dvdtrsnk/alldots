import type { Transporter } from "nodemailer";
import { renderAuthMail, type RenderedAuthMail } from "./authMailCatalog.js";
import { escapeHtml, sendMailWithTimeout } from "./authMailSend.js";
import type {
  EmailChangeMailer,
  SendEmailChangeConfirmationInput,
  SendEmailChangedNoticeInput,
} from "./emailChangeActions.js";
import {
  renderExternalIdentityNotice,
  type ExternalIdentityNoticeMailer,
  type SendExternalIdentityNoticeInput,
} from "./externalIdentityNoticeMail.js";

export interface SendPasswordResetEmailInput {
  to: string;
  resetUrl: string;
  /** An unknown value renders English. */
  locale: string;
}

export interface PasswordResetMailer {
  sendPasswordResetEmail(input: SendPasswordResetEmailInput): Promise<void>;
}

/** Fails loudly rather than pretending to have sent mail when no SMTP is wired up. */
export const noopPasswordResetMailer: PasswordResetMailer & ExternalIdentityNoticeMailer & EmailChangeMailer = {
  async sendPasswordResetEmail() {
    throw new Error("No password-reset mailer configured for this composition root");
  },
  async sendExternalIdentityNotice() {
    throw new Error("No password-reset mailer configured for this composition root");
  },
  async sendEmailChangeConfirmation() {
    throw new Error("No password-reset mailer configured for this composition root");
  },
  async sendEmailChangedNotice() {
    throw new Error("No password-reset mailer configured for this composition root");
  },
};

const DEFAULT_SEND_TIMEOUT_MS = 30_000;

/**
 * Sends with the application's own SMTP credentials, deliberately not via `sendDraftEmail`, which
 * needs an owning Mailbox item and Sent folder. `timeoutMs` bounds an unresponsive SMTP server. It
 * also sends the notices of a linked or unlinked external identity and the mails of an email change.
 */
export class NodemailerPasswordResetMailer
  implements PasswordResetMailer, ExternalIdentityNoticeMailer, EmailChangeMailer
{
  constructor(
    private readonly transporter: Pick<Transporter, "sendMail">,
    private readonly fromAddress: string,
    private readonly timeoutMs: number = DEFAULT_SEND_TIMEOUT_MS,
  ) {}

  async sendPasswordResetEmail(input: SendPasswordResetEmailInput): Promise<void> {
    const mail = await renderAuthMail("passwordReset", input.locale, { url: input.resetUrl }, escapeHtml);
    await this.send(input.to, mail, "Password-reset email");
  }

  async sendExternalIdentityNotice(input: SendExternalIdentityNoticeInput): Promise<void> {
    await this.send(input.to, await renderExternalIdentityNotice(input, escapeHtml), "External-identity notice");
  }

  async sendEmailChangeConfirmation(input: SendEmailChangeConfirmationInput): Promise<void> {
    const mail = await renderAuthMail("emailChangeConfirm", input.locale, { url: input.confirmUrl }, escapeHtml);
    await this.send(input.to, mail, "Email-change confirmation");
  }

  async sendEmailChangedNotice(input: SendEmailChangedNoticeInput): Promise<void> {
    await this.send(
      input.to,
      await renderAuthMail("emailChanged", input.locale, {}, escapeHtml),
      "Email-changed notice",
    );
  }

  private async send(to: string, mail: RenderedAuthMail, what: string): Promise<void> {
    await sendMailWithTimeout(
      this.transporter,
      { from: this.fromAddress, to, subject: mail.subject, text: mail.text, html: mail.html },
      this.timeoutMs,
      what,
    );
  }
}
