import type { Transporter } from "nodemailer";
import { renderAuthMail } from "../auth/authMailCatalog.js";
import { escapeHtml, sendMailWithTimeout } from "../auth/authMailSend.js";

export interface SendInviteEmailInput {
  to: string;
  inviteUrl: string;
  /** Locale of the admin who created the invitation; an unknown value renders English. */
  locale: string;
}

export interface InviteMailer {
  sendInviteEmail(input: SendInviteEmailInput): Promise<void>;
}

const DEFAULT_SEND_TIMEOUT_MS = 30_000;

/** SMTP mailer for account invitations; `timeoutMs` keeps an unresponsive server from holding the send open. */
export class NodemailerInviteMailer implements InviteMailer {
  constructor(
    private readonly transporter: Pick<Transporter, "sendMail">,
    private readonly fromAddress: string,
    private readonly timeoutMs: number = DEFAULT_SEND_TIMEOUT_MS,
  ) {}

  async sendInviteEmail(input: SendInviteEmailInput): Promise<void> {
    const mail = await renderAuthMail("invite", input.locale, { url: input.inviteUrl }, escapeHtml);
    await sendMailWithTimeout(
      this.transporter,
      { from: this.fromAddress, to: input.to, subject: mail.subject, text: mail.text, html: mail.html },
      this.timeoutMs,
      "Invite email",
    );
  }
}
