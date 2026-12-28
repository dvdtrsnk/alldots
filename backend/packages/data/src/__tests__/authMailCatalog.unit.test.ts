import { describe, expect, it, vi } from "vitest";
import { NodemailerPasswordResetMailer } from "../auth/passwordResetMail.js";
import { NodemailerInviteMailer } from "../tenancy/inviteMail.js";
import { buildSpaceInvitationsUrl, NodemailerSpaceInvitationMailer } from "../tenancy/spaceInvitationMail.js";
import { renderAuthMail } from "../auth/authMailCatalog.js";
import type { SendExternalIdentityNoticeInput } from "../auth/externalIdentityNoticeMail.js";

const URL_WITH_SPECIALS = 'https://app.example.test/?page=x&a="b"<c>#token=abc';
const ESCAPED_URL = "https://app.example.test/?page=x&amp;a=&quot;b&quot;&lt;c&gt;#token=abc";
const PLAIN_URL = "https://app.example.test/?page=x#token=abc";

function count(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

function sender() {
  const sendMail = vi.fn().mockResolvedValue(undefined);
  return { sendMail, transporter: { sendMail } };
}

function sentMail(value: unknown): { subject: string; text: string; html: string } {
  if (
    typeof value !== "object" ||
    value === null ||
    !("subject" in value) ||
    typeof value.subject !== "string" ||
    !("text" in value) ||
    typeof value.text !== "string" ||
    !("html" in value) ||
    typeof value.html !== "string"
  )
    throw new Error("Expected a rendered auth email");
  return { subject: value.subject, text: value.text, html: value.html };
}

function expectOneAnchor(html: string, escapedUrl: string): void {
  const anchors = [...html.matchAll(/<a\b[^>]*>.*?<\/a>/g)];
  expect(anchors).toHaveLength(1);
  expect(anchors[0]?.[0]).toBe(`<a href="${escapedUrl}">${escapedUrl}</a>`);
}

async function sentByReset(locale: string, resetUrl = PLAIN_URL) {
  const { sendMail, transporter } = sender();
  await new NodemailerPasswordResetMailer(transporter, "from@example.test").sendPasswordResetEmail({
    to: "to@example.test",
    resetUrl,
    locale,
  });
  return sentMail(sendMail.mock.calls[0]?.[0]);
}

async function sentByInvite(locale: string, inviteUrl = PLAIN_URL) {
  const { sendMail, transporter } = sender();
  await new NodemailerInviteMailer(transporter, "from@example.test").sendInviteEmail({
    to: "to@example.test",
    inviteUrl,
    locale,
  });
  return sentMail(sendMail.mock.calls[0]?.[0]);
}

async function sentByNotice(input: Omit<SendExternalIdentityNoticeInput, "to">) {
  const { sendMail, transporter } = sender();
  await new NodemailerPasswordResetMailer(transporter, "from@example.test").sendExternalIdentityNotice({
    to: "to@example.test",
    ...input,
  });
  expect(sendMail).toHaveBeenCalledTimes(1);
  const options: unknown = sendMail.mock.calls[0]?.[0];
  expect(options).toMatchObject({ from: "from@example.test", to: "to@example.test" });
  return sentMail(options);
}

describe("external identity notices", () => {
  it("renders the English link notice naming the provider and telling the reader what to do", async () => {
    const mail = await sentByNotice({ kind: "externalIdentityLinked", provider: "google", locale: "en" });
    expect(mail.subject).toBe("Sign-in with Google was added to your account");
    expect(mail.text).toBe(
      "Sign-in with Google was just added to your Alldots account, so it can now be used to sign in.\n\nIf you didn't do this, change your password right away and review your sign-in methods in your account settings.",
    );
    expect(mail.html).toBe(
      "<p>Sign-in with Google was just added to your Alldots account, so it can now be used to sign in.</p><p>If you didn't do this, change your password right away and review your sign-in methods in your account settings.</p>",
    );
  });

  it("renders the English unlink notice", async () => {
    const mail = await sentByNotice({ kind: "externalIdentityUnlinked", provider: "microsoft", locale: "en" });
    expect(mail.subject).toBe("Sign-in with Microsoft was removed from your account");
    expect(mail.text).toContain("Sign-in with Microsoft was just removed from your Alldots account");
    expect(mail.text).toContain("change your password right away and review your sign-in methods");
    expect(mail.html).toContain("<p>Sign-in with Microsoft was just removed from your Alldots account");
  });

  it("renders both notices in Czech", async () => {
    const linked = await sentByNotice({ kind: "externalIdentityLinked", provider: "microsoft", locale: "cs" });
    expect(linked.subject).toBe("K vašemu účtu bylo přidáno přihlašování přes Microsoft");
    expect(linked.text).toContain("K vašemu účtu Alldots bylo právě přidáno přihlašování přes Microsoft");
    expect(linked.html).toContain("ihned si změňte heslo a v nastavení účtu zkontrolujte způsoby přihlášení");
    const unlinked = await sentByNotice({ kind: "externalIdentityUnlinked", provider: "google", locale: "cs" });
    expect(unlinked.subject).toBe("Z vašeho účtu bylo odebráno přihlašování přes Google");
    expect(unlinked.text).toContain("ihned si změňte heslo a v nastavení účtu zkontrolujte způsoby přihlášení");
  });

  it("falls back to English for an unknown locale", async () => {
    const mail = await sentByNotice({ kind: "externalIdentityUnlinked", provider: "google", locale: "de" });
    expect(mail.subject).toBe("Sign-in with Google was removed from your account");
  });

  it("leaves no placeholder unfilled in any notice", async () => {
    for (const kind of ["externalIdentityLinked", "externalIdentityUnlinked"] as const) {
      for (const locale of ["en", "cs"]) {
        const mail = await sentByNotice({ kind, provider: "google", locale });
        expect(`${mail.subject}${mail.text}${mail.html}`).not.toMatch(/\{\w+\}/);
      }
    }
  });
});

describe("email change mails", () => {
  async function sentByEmailChange(send: (mailer: NodemailerPasswordResetMailer) => Promise<void>) {
    const { sendMail, transporter } = sender();
    await send(new NodemailerPasswordResetMailer(transporter, "from@example.test"));
    expect(sendMail).toHaveBeenCalledTimes(1);
    const options: unknown = sendMail.mock.calls[0]?.[0];
    expect(options).toMatchObject({ from: "from@example.test", to: "to@example.test" });
    return sentMail(options);
  }

  const confirmation = (locale: string, confirmUrl = PLAIN_URL) =>
    sentByEmailChange((mailer) => mailer.sendEmailChangeConfirmation({ to: "to@example.test", confirmUrl, locale }));
  const notice = (locale: string) =>
    sentByEmailChange((mailer) => mailer.sendEmailChangedNotice({ to: "to@example.test", locale }));

  it("renders the English confirmation with one link and its expiry", async () => {
    const mail = await confirmation("en");
    expect(mail.subject).toBe("Confirm your new email address");
    expect(mail.text).toBe(
      `Use this link to make this address the email of your Alldots account:\n\n${PLAIN_URL}\n\nThis link expires in 30 minutes and can only be used once. If you didn't request this, you can safely ignore this email.`,
    );
    expectOneAnchor(mail.html, PLAIN_URL);
  });

  it("renders the Czech confirmation", async () => {
    const mail = await confirmation("cs");
    expect(mail.subject).toBe("Potvrďte svou novou e-mailovou adresu");
    expect(mail.text).toContain("Odkaz platí 30 minut a lze jej použít jen jednou.");
    expect(count(mail.text, PLAIN_URL)).toBe(1);
    expectOneAnchor(mail.html, PLAIN_URL);
  });

  it("HTML-escapes the URL in the html body of the confirmation and leaves the text body verbatim", async () => {
    const mail = await confirmation("en", URL_WITH_SPECIALS);
    expectOneAnchor(mail.html, ESCAPED_URL);
    expect(count(mail.text, URL_WITH_SPECIALS)).toBe(1);
  });

  it("renders the notice to the previous address in English and in Czech", async () => {
    const english = await notice("en");
    expect(english.subject).toBe("The email of your account was changed");
    expect(english.text).toBe(
      "The email address of your Alldots account was just changed. Password sign-in, password resets and notices now use the new address.\n\nIf you didn't do this, contact the administrator of your Alldots server right away.",
    );
    const czech = await notice("cs");
    expect(czech.subject).toBe("E-mail vašeho účtu byl změněn");
    expect(czech.html).toContain("ihned kontaktujte správce svého serveru Alldots");
  });

  it("falls back to English for an unknown locale and leaves no placeholder unfilled", async () => {
    expect((await notice("de")).subject).toBe("The email of your account was changed");
    for (const locale of ["en", "cs"]) {
      for (const mail of [await confirmation(locale), await notice(locale)]) {
        expect(`${mail.subject}${mail.text}${mail.html}`).not.toMatch(/\{\w+\}/);
      }
    }
  });
});

describe("renderAuthMail placeholders", () => {
  it("fills every placeholder in one pass, so a value is never searched for further placeholders", async () => {
    const rendered = await renderAuthMail("invite", "en", { url: "https://x.test/{provider}" }, (v) => v);
    expect(rendered.text).toContain("https://x.test/{provider}");
  });

  it("leaves a placeholder without a value as written", async () => {
    const rendered = await renderAuthMail("externalIdentityLinked", "en", {}, (v) => v);
    expect(rendered.subject).toBe("Sign-in with {provider} was added to your account");
  });

  it("escapes a value in the html part only", async () => {
    const rendered = await renderAuthMail("externalIdentityLinked", "en", { provider: "<b>" }, (v) =>
      v.replace(/</g, "&lt;").replace(/>/g, "&gt;"),
    );
    expect(rendered.subject).toBe("Sign-in with <b> was added to your account");
    expect(rendered.text).toContain("Sign-in with <b> was just added");
    expect(rendered.html).toContain("Sign-in with &lt;b&gt; was just added");
  });
});

describe("auth mail catalog (issue #1356)", () => {
  it("retries catalog loading after a transient failure", async () => {
    const registry = await vi.importActual<typeof import("@alldots/module-registry")>("@alldots/module-registry");
    const load = vi.fn(registry.loadModuleCatalogs).mockRejectedValueOnce(new Error("catalog temporarily unavailable"));
    vi.doMock("@alldots/module-registry", () => ({ ...registry, loadModuleCatalogs: load }));
    vi.resetModules();
    try {
      const { renderAuthMail: freshRenderer } = await import("../auth/authMailCatalog.js");
      await expect(freshRenderer("invite", "en", { url: PLAIN_URL }, (value) => value)).rejects.toThrow(
        "catalog temporarily unavailable",
      );
      const rendered = await freshRenderer("invite", "en", { url: PLAIN_URL }, (value) => value);
      expect(rendered.subject).toBe("You have been invited to Alldots");
      expect(rendered.text).toContain(PLAIN_URL);
      await freshRenderer("passwordReset", "cs", { url: PLAIN_URL }, (value) => value);
      expect(load).toHaveBeenCalledTimes(2);
    } finally {
      vi.doUnmock("@alldots/module-registry");
      vi.resetModules();
    }
  });

  it("renders the English password-reset email with today's wording and one link", async () => {
    const mail = await sentByReset("en");
    expect(mail.subject).toBe("Reset your password");
    expect(mail.text).toBe(
      `Use this link to reset your password:\n\n${PLAIN_URL}\n\nThis link expires in 30 minutes and can only be used once. If you didn't request this, you can safely ignore this email.`,
    );
    expect(mail.html).toBe(
      `<p>Use the link below to reset your password. This link expires in 30 minutes and can only be used once.</p><p><a href="${PLAIN_URL}">${PLAIN_URL}</a></p><p>If you didn't request this, you can safely ignore this email.</p>`,
    );
    expect(count(mail.text, PLAIN_URL)).toBe(1);
    expectOneAnchor(mail.html, PLAIN_URL);
  });

  it("renders the Czech password-reset email", async () => {
    const mail = await sentByReset("cs");
    expect(mail.subject).toBe("Obnovte si heslo");
    expect(mail.text).toContain("Heslo si obnovíte");
    expect(mail.html).toContain("Heslo si obnovíte");
    expect(count(mail.text, PLAIN_URL)).toBe(1);
    expect(count(mail.html, PLAIN_URL)).toBe(2);
    expectOneAnchor(mail.html, PLAIN_URL);
  });

  it("renders the English invitation email with today's wording", async () => {
    const mail = await sentByInvite("en");
    expect(mail.subject).toBe("You have been invited to Alldots");
    expect(mail.text).toBe(
      `You have been invited to Alldots. Open this link to create your account:\n\n${PLAIN_URL}\n\nThis link expires in 7 days and can only be used once.`,
    );
    expect(mail.html).toBe(
      `<p>You have been invited to Alldots. Open the link below to create your account. This link expires in 7 days and can only be used once.</p><p><a href="${PLAIN_URL}">${PLAIN_URL}</a></p>`,
    );
    expect(count(mail.text, PLAIN_URL)).toBe(1);
    expectOneAnchor(mail.html, PLAIN_URL);
  });

  it("renders the Czech invitation email", async () => {
    const mail = await sentByInvite("cs");
    expect(mail.subject).toBe("Byli jste pozváni do Alldotsu");
    expect(mail.text).toContain("Účet si vytvoříte");
    expect(mail.html).toContain("Účet si vytvoříte");
    expect(count(mail.text, PLAIN_URL)).toBe(1);
    expect(count(mail.html, PLAIN_URL)).toBe(2);
    expectOneAnchor(mail.html, PLAIN_URL);
  });

  it("HTML-escapes the URL in the html body of both emails and leaves the text body verbatim", async () => {
    for (const mail of [await sentByReset("cs", URL_WITH_SPECIALS), await sentByInvite("en", URL_WITH_SPECIALS)]) {
      expect(count(mail.html, ESCAPED_URL)).toBe(2);
      expectOneAnchor(mail.html, ESCAPED_URL);
      expect(mail.html).not.toContain(URL_WITH_SPECIALS);
      expect(count(mail.text, URL_WITH_SPECIALS)).toBe(1);
    }
  });

  it("falls back to English for an unknown locale", async () => {
    expect((await sentByReset("de")).subject).toBe("Reset your password");
    expect((await sentByInvite("")).subject).toBe("You have been invited to Alldots");
  });

  it("keeps $ sequences in the URL literal", async () => {
    const rendered = await renderAuthMail("invite", "en", { url: "https://x.test/$&$1" }, (v) => v);
    expect(rendered.text).toContain("https://x.test/$&$1");
  });
});

describe("space invitation mail", () => {
  async function sentBySpaceInvitation(locale: string, names: { projectName: string; inviterName: string }) {
    const { sendMail, transporter } = sender();
    await new NodemailerSpaceInvitationMailer(transporter, "from@example.test").sendSpaceInvitationEmail({
      to: "to@example.test",
      locale,
      url: PLAIN_URL,
      ...names,
    });
    expect(sendMail).toHaveBeenCalledTimes(1);
    const options: unknown = sendMail.mock.calls[0]?.[0];
    expect(options).toMatchObject({ from: "from@example.test", to: "to@example.test" });
    return sentMail(options);
  }

  it.each([
    ["en", "Olga invited you to the project Family"],
    ["cs", "Olga vás pozval(a) do projektu Family"],
    ["de", "Olga invited you to the project Family"],
  ])("renders the %s subject with the inviter and the project, and falls back to English", async (locale, subject) => {
    const mail = await sentBySpaceInvitation(locale, { projectName: "Family", inviterName: "Olga" });
    expect(mail.subject).toBe(subject);
    expect(mail.text).toContain(PLAIN_URL);
    expectOneAnchor(mail.html, PLAIN_URL);
  });

  it("escapes the names in the html part only", async () => {
    const mail = await sentBySpaceInvitation("en", { projectName: "<b>Home</b>", inviterName: "A & B" });
    expect(mail.text).toContain('"<b>Home</b>"');
    expect(mail.html).toContain("&lt;b&gt;Home&lt;/b&gt;");
    expect(mail.html).toContain("A &amp; B");
    expect(mail.html).not.toContain("<b>");
  });

  it("links to the invitations page on the origin of the app address", () => {
    expect(buildSpaceInvitationsUrl("https://alldots.example.test/some/path?x=1#frag")).toBe(
      "https://alldots.example.test/?page=project-invitations",
    );
  });
});
