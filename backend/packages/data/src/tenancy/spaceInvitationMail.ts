import type { Transporter } from "nodemailer";
import { renderAuthMail } from "../auth/authMailCatalog.js";
import { escapeHtml, sendMailWithTimeout } from "../auth/authMailSend.js";

export interface SendSpaceInvitationEmailInput {
  to: string;
  projectName: string;
  inviterName: string;
  /** Locale of the invitee's account; an unknown value renders English. */
  locale: string;
  /** The page of the app that lists the invitee's pending invitations. */
  url: string;
}

export interface SpaceInvitationMailer {
  sendSpaceInvitationEmail(input: SendSpaceInvitationEmailInput): Promise<void>;
}

const DEFAULT_SEND_TIMEOUT_MS = 30_000;

/** The page of the app where an invitee answers an invitation; `appBaseUrl` contributes only its origin. */
export function buildSpaceInvitationsUrl(appBaseUrl: string): string {
  return `${new URL(appBaseUrl).origin}/?page=project-invitations`;
}

/** SMTP mailer for space invitations; `timeoutMs` keeps an unresponsive server from holding the send open. */
export class NodemailerSpaceInvitationMailer implements SpaceInvitationMailer {
  constructor(
    private readonly transporter: Pick<Transporter, "sendMail">,
    private readonly fromAddress: string,
    private readonly timeoutMs: number = DEFAULT_SEND_TIMEOUT_MS,
  ) {}

  async sendSpaceInvitationEmail(input: SendSpaceInvitationEmailInput): Promise<void> {
    const mail = await renderAuthMail(
      "spaceInvitation",
      input.locale,
      { projectName: input.projectName, inviterName: input.inviterName, url: input.url },
      escapeHtml,
    );
    await sendMailWithTimeout(
      this.transporter,
      { from: this.fromAddress, to: input.to, subject: mail.subject, text: mail.text, html: mail.html },
      this.timeoutMs,
      "Space invitation email",
    );
  }
}
