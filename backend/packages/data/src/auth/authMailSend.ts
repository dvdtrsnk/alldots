import type { SendMailOptions, Transporter } from "nodemailer";

/** Defense in depth: today's URLs are safe, but a differently built URL must not inject HTML. */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Sends one message; `timeoutMs` bounds an unresponsive SMTP server. */
export async function sendMailWithTimeout(
  transporter: Pick<Transporter, "sendMail">,
  message: SendMailOptions,
  timeoutMs: number,
  what: string,
): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      transporter.sendMail(message),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${what} send timed out after ${timeoutMs}ms`)), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
