import { createHash, generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import { createServer, type RequestListener, type Server } from "node:http";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Pool } from "pg";
import { z } from "zod";
import { runAsSystem } from "@alldots/shared";
import { createRuntimeRolePool, getTestPool, resetDatabase, tenantForNextTestUser } from "@alldots/data/testSupport";
import {
  startTestOidcProvider,
  type TestIdTokenOverrides,
  type TestOidcProvider,
} from "@alldots/data/testSupport/testOidcProvider";
import {
  acceptInvitation,
  createExternalIdentityProviderRegistry,
  createInvite,
  createSession,
  createUser,
  deviceFromUserAgent,
  generateOpaqueToken,
  hashPassword,
  NodemailerPasswordResetMailer,
  NotFoundError,
  revokeInvite,
  revokeUserSession,
  suspendAccount,
  UnauthorizedError,
  unlinkExternalIdentity,
  withTransaction,
  type ExternalIdentityNoticeMailer,
  type ExternalIdentityProviderRegistry,
  type PasswordResetMailer,
  type SendExternalIdentityNoticeInput,
  type UserRow,
} from "@alldots/data";
import {
  createAuthRequestListener,
  EXTERNAL_SIGN_IN_COOKIE_NAME,
  SESSION_COOKIE_NAME,
  type AuthRequestListenerOptions,
} from "../authHandler.js";
import { createClientIpThrottle } from "../clientIpThrottle.js";
import { createInvitationRequestListener } from "../invitationHandler.js";
import { logger } from "../logger.js";

const PASSWORD = "s3cret-password";
const APP_BASE_URL = "https://app.example.test";
const CLIENT_ID = "google-client";
const CLIENT_SECRET = "google-secret";
const START_PATH = "/api/auth/external/start";
const CALLBACK_PATH = "/api/auth/external/callback";
const LINK_BODY = { provider: "google", purpose: "link", platform: "web" };
const SIGN_IN_BODY = { provider: "google", purpose: "signIn", platform: "web" };

const startBody = z.object({ authorizeUrl: z.string() });
const errorBody = z.object({ code: z.string() });
const sessionBody = z.object({ session: z.object({ id: z.string() }) });
const tokenBody = z.object({ token: z.string() });

const noopMailer: PasswordResetMailer = {
  async sendPasswordResetEmail() {},
};

const silentNoticeMailer: ExternalIdentityNoticeMailer = { async sendExternalIdentityNotice() {} };

const sentMailShape = z.object({ to: z.string(), subject: z.string(), text: z.string(), html: z.string() });

interface NoticeRecorder {
  mailer: ExternalIdentityNoticeMailer;
  /** Every notice handed to the mailer, recorded when the send starts (right after the commit). */
  notices: SendExternalIdentityNoticeInput[];
  /** What the production mailer gave SMTP; a send lands here after its catalog is rendered. */
  sent(): Array<z.infer<typeof sentMailShape>>;
}

/** The production mailer over a fake SMTP transport; `failing` makes every SMTP send reject. */
function noticeRecorder(options: { failing?: boolean } = {}): NoticeRecorder {
  const sendMail = vi.fn(async (_mail: unknown) => {
    if (options.failing) throw Object.assign(new Error("Message rejected"), { code: "EMESSAGE", responseCode: 554 });
    return { envelope: { from: false as const, to: [] }, messageId: "<sent@example.test>" };
  });
  const production = new NodemailerPasswordResetMailer({ sendMail }, "from@example.test");
  const notices: SendExternalIdentityNoticeInput[] = [];
  return {
    notices,
    sent: () => sendMail.mock.calls.map(([mail]) => sentMailShape.parse(mail)),
    mailer: {
      sendExternalIdentityNotice(input) {
        notices.push(input);
        return production.sendExternalIdentityNotice(input);
      },
    },
  };
}

let pool: Pool;
let op: TestOidcProvider;
let passwordHash: Promise<string> | undefined;

beforeAll(async () => {
  pool = getTestPool();
  op = await startTestOidcProvider({ clientId: CLIENT_ID, clientSecret: CLIENT_SECRET });
});

afterAll(async () => {
  try {
    await op.stop();
  } finally {
    await pool.end();
  }
});

function googleOnlyRegistry(): ExternalIdentityProviderRegistry {
  return createExternalIdentityProviderRegistry({
    clients: { google: { clientId: CLIENT_ID, clientSecret: CLIENT_SECRET } },
    issuers: { google: op.issuer },
    execute: op.execute,
  });
}

async function makeUser(email: string, role?: "admin", locale?: string): Promise<UserRow> {
  return createUser(pool, {
    tenantId: await tenantForNextTestUser(pool),
    email,
    passwordHash: await (passwordHash ??= hashPassword(PASSWORD)),
    ...(role ? { role } : {}),
    ...(locale ? { locale } : {}),
  });
}

interface Listening {
  base: string;
  close(): Promise<void>;
}

async function listen(listener: RequestListener): Promise<Listening> {
  const server: Server = createServer(listener);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("expected a bound TCP address");
  return {
    base: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

function listenerWith(listenerPool: Pool, options: Partial<AuthRequestListenerOptions> = {}): RequestListener {
  return createAuthRequestListener(listenerPool, {
    passwordResetMailer: noopMailer,
    appBaseUrl: APP_BASE_URL,
    externalIdentityProviders: googleOnlyRegistry(),
    externalIdentityNoticeMailer: silentNoticeMailer,
    ...options,
  });
}

function cookieValue(res: Response, name: string): string {
  const match = res.headers.get("set-cookie")?.match(new RegExp(`${name}=([^;]*)`));
  if (!match?.[1]) throw new Error(`expected a ${name} cookie`);
  return match[1];
}

interface CallbackAnswer {
  status: number;
  result: string | null;
  location: URL | null;
  setCookie: string | null;
  cookies: string[];
  referrerPolicy: string | null;
}

interface IdentityRow {
  user_id: string;
  provider: string;
  issuer: string;
  subject: string;
  email_at_provider: string | null;
}

async function identities(): Promise<IdentityRow[]> {
  const { rows } = await pool.query<IdentityRow>(
    "SELECT user_id, provider, issuer, subject, email_at_provider FROM user_external_identities ORDER BY created_at, id",
  );
  return rows;
}

async function stateCount(): Promise<number> {
  const { rows } = await pool.query<{ count: number }>("SELECT count(*)::int AS count FROM external_sign_in_states");
  return rows[0]?.count ?? -1;
}

/** Which client each identity's kept refresh token was issued to; `null` when none is kept. */
async function refreshTokenClients(): Promise<Array<{ provider: string; client_id: string | null; sealed: boolean }>> {
  const { rows } = await pool.query<{ provider: string; client_id: string | null; sealed: boolean }>(
    `SELECT provider, refresh_token_client_id AS client_id, refresh_token_ciphertext IS NOT NULL AS sealed
       FROM user_external_identities ORDER BY created_at, id`,
  );
  return rows;
}

function createApi(base: () => string) {
  const login = async (email: string, platform: "web" | "ios" = "web") => {
    const res = await fetch(`${base()}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password: PASSWORD, platform }),
    });
    expect(res.status).toBe(200);
    return res;
  };
  const webSession = async (email: string) => {
    const cookie = `${SESSION_COOKIE_NAME}=${cookieValue(await login(email), SESSION_COOKIE_NAME)}`;
    const current = await fetch(`${base()}/api/auth/session`, { headers: { Cookie: cookie } });
    return { cookie, sessionId: sessionBody.parse(await current.json()).session.id };
  };
  const start = (headers: Record<string, string>, body: unknown = LINK_BODY) =>
    fetch(`${base()}${START_PATH}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
  const startLink = async (sessionCookie: string) => {
    const res = await start({ Cookie: sessionCookie });
    expect(res.status).toBe(200);
    const { authorizeUrl } = startBody.parse(await res.json());
    return { authorizeUrl, binding: cookieValue(res, EXTERNAL_SIGN_IN_COOKIE_NAME), res };
  };
  const callback = async (
    search: string,
    binding: string | null,
    headers: Record<string, string> = {},
  ): Promise<CallbackAnswer> => {
    const res = await fetch(`${base()}${CALLBACK_PATH}${search}`, {
      redirect: "manual",
      headers: binding === null ? headers : { ...headers, Cookie: `${EXTERNAL_SIGN_IN_COOKIE_NAME}=${binding}` },
    });
    const locationHeader = res.headers.get("location");
    const location = locationHeader === null ? null : new URL(locationHeader);
    return {
      status: res.status,
      result: location?.searchParams.get("result") ?? null,
      location,
      setCookie: res.headers.get("set-cookie"),
      cookies: res.headers.getSetCookie(),
      referrerPolicy: res.headers.get("referrer-policy"),
    };
  };
  /** Starts a link for the session, lets the provider answer, and presents its redirect with the binding. */
  const link = async (sessionCookie: string, authorizeOptions: { error?: string } = {}) => {
    const started = await startLink(sessionCookie);
    const redirected = await op.authorize(started.authorizeUrl, authorizeOptions);
    return callback(redirected.search, started.binding);
  };
  /** Starts a sign-in without a session, lets the provider answer, and presents its redirect with the binding. */
  const signIn = async (headers: Record<string, string> = {}) => {
    const res = await start({}, SIGN_IN_BODY);
    expect(res.status).toBe(200);
    const { authorizeUrl } = startBody.parse(await res.json());
    const redirected = await op.authorize(authorizeUrl);
    return callback(redirected.search, cookieValue(res, EXTERNAL_SIGN_IN_COOKIE_NAME), headers);
  };
  return { login, webSession, start, startLink, callback, link, signIn };
}

const CLEARED_BINDING = `${EXTERNAL_SIGN_IN_COOKIE_NAME}=; Path=/api/auth/external; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;

describe("external sign-in: linking a Google or Microsoft identity on the web", () => {
  let server: Listening;
  let notices: NoticeRecorder;
  const api = createApi(() => server.base);

  beforeEach(async () => {
    await resetDatabase(pool);
    notices = noticeRecorder();
    server = await listen(listenerWith(pool, { externalIdentityNoticeMailer: notices.mailer }));
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await server.close();
  });

  describe(`POST ${START_PATH}`, () => {
    it("answers the provider's authorization URL and sets the binding cookie for a web session", async () => {
      await makeUser("person@example.com");
      const { cookie } = await api.webSession("person@example.com");

      const { authorizeUrl, res } = await api.startLink(cookie);

      const url = new URL(authorizeUrl);
      expect(`${url.origin}${url.pathname}`).toBe(`${op.issuer.href}/authorize`);
      expect(url.searchParams.get("client_id")).toBe(CLIENT_ID);
      expect(url.searchParams.get("redirect_uri")).toBe(`${APP_BASE_URL}${CALLBACK_PATH}`);
      expect(url.searchParams.get("scope")).toBe("openid email profile");
      expect(url.searchParams.get("response_type")).toBe("code");
      expect(url.searchParams.get("code_challenge_method")).toBe("S256");
      expect(url.searchParams.get("prompt")).toBe("select_account");
      for (const name of ["state", "nonce", "code_challenge"]) {
        expect(url.searchParams.get(name)).toMatch(/^[A-Za-z0-9_-]{43}$/);
      }
      expect(res.headers.get("set-cookie")).toMatch(
        new RegExp(
          `^${EXTERNAL_SIGN_IN_COOKIE_NAME}=[A-Za-z0-9_-]{43}; Path=/api/auth/external; HttpOnly; Secure; SameSite=Lax; Max-Age=600$`,
        ),
      );
      expect(await stateCount()).toBe(1);
    });

    it("answers 401 for a link without a session and writes no state", async () => {
      const res = await api.start({});
      expect(res.status).toBe(401);
      expect(await stateCount()).toBe(0);
    });

    // The purpose decides whether a session is needed, so it is validated before one is asked for.
    it.each([
      ["without a purpose", {}],
      ["with an unknown purpose", { ...LINK_BODY, purpose: "merge" }],
    ])("answers 400 validation_failed for a body %s and without a session", async (_name, body) => {
      const res = await api.start({}, body);
      expect(res.status).toBe(400);
      const refused = z.object({ code: z.string(), details: z.object({ field: z.string() }) }).parse(await res.json());
      expect(refused).toEqual({ code: "validation_failed", details: { field: "purpose" } });
      expect(await stateCount()).toBe(0);
    });

    it("answers 401 for a native session, which carries no browser cookie", async () => {
      await makeUser("person@example.com");
      const { token } = tokenBody.parse(await (await api.login("person@example.com", "ios")).json());

      const res = await api.start({ Authorization: `Bearer ${token}` });

      expect(res.status).toBe(401);
      expect(await stateCount()).toBe(0);
    });

    it.each([["microsoft"], ["apple"]])(
      "answers 400 external_provider_unavailable for %s without configuration and writes no state",
      async (provider) => {
        await makeUser("person@example.com");
        const { cookie } = await api.webSession("person@example.com");

        const res = await api.start({ Cookie: cookie }, { ...LINK_BODY, provider });

        expect(res.status).toBe(400);
        expect(errorBody.parse(await res.json()).code).toBe("external_provider_unavailable");
        expect(res.headers.get("set-cookie")).toBeNull();
        expect(await stateCount()).toBe(0);
      },
    );

    it.each([
      ["an unknown provider", { ...LINK_BODY, provider: "github" }],
      ["an unknown purpose", { ...LINK_BODY, purpose: "merge" }],
      ["an unknown platform", { ...LINK_BODY, platform: "windows" }],
      ["a missing provider", { purpose: "link", platform: "web" }],
      ["a body that is not an object", "[]"],
    ])("answers 400 validation_failed for %s and writes no state", async (_name, body) => {
      await makeUser("person@example.com");
      const { cookie } = await api.webSession("person@example.com");

      const res = await api.start({ Cookie: cookie }, body);

      expect(res.status).toBe(400);
      expect(errorBody.parse(await res.json()).code).toBe("validation_failed");
      expect(await stateCount()).toBe(0);
    });
  });

  describe(`GET ${CALLBACK_PATH}`, () => {
    it("links the token's issuer, subject and email to the starting user and redirects with linked", async () => {
      const user = await makeUser("person@example.com");
      const { cookie } = await api.webSession("person@example.com");
      op.setNextIdToken({ sub: "google-subject-1", email: "person@gmail.example" });

      const answer = await api.link(cookie);

      expect(answer.status).toBe(303);
      expect(answer.location?.href).toBe(`${APP_BASE_URL}/?page=external-sign-in&result=linked`);
      expect(answer.setCookie).toBe(CLEARED_BINDING);
      expect(answer.referrerPolicy).toBe("no-referrer");
      expect(await identities()).toEqual([
        {
          user_id: user.id,
          provider: "google",
          issuer: op.issuer.href,
          subject: "google-subject-1",
          email_at_provider: "person@gmail.example",
        },
      ]);
    });

    it("stores no email when the token carries none", async () => {
      await makeUser("person@example.com");
      const { cookie } = await api.webSession("person@example.com");
      op.setNextIdToken({ email: null });

      expect((await api.link(cookie)).result).toBe("linked");
      expect((await identities()).map((row) => row.email_at_provider)).toEqual([null]);
    });

    it("refuses a second use of the same state", async () => {
      await makeUser("person@example.com");
      const { cookie } = await api.webSession("person@example.com");
      const started = await api.startLink(cookie);
      const redirected = await op.authorize(started.authorizeUrl);
      expect((await api.callback(redirected.search, started.binding)).result).toBe("linked");
      const tokenRequests = op.tokenRequestCount();

      const replay = await api.callback(redirected.search, started.binding);

      expect(replay.status).toBe(303);
      expect(replay.result).toBe("external_sign_in_failed");
      expect(replay.setCookie).toBe(CLEARED_BINDING);
      expect(op.tokenRequestCount()).toBe(tokenRequests);
      expect(await identities()).toHaveLength(1);
    });

    describe("refuses with external_sign_in_failed and writes no identity", () => {
      let user: UserRow;
      let cookie: string;
      let sessionId: string;

      beforeEach(async () => {
        user = await makeUser("person@example.com");
        ({ cookie, sessionId } = await api.webSession("person@example.com"));
      });

      async function expectRefused(answer: CallbackAnswer): Promise<void> {
        expect(answer.status).toBe(303);
        expect(answer.location?.href).toBe(`${APP_BASE_URL}/?page=external-sign-in&result=external_sign_in_failed`);
        expect(answer.setCookie).toBe(CLEARED_BINDING);
        expect(answer.referrerPolicy).toBe("no-referrer");
        expect(await identities()).toEqual([]);
        expect(notices.notices).toEqual([]);
      }

      it("for an unknown state", async () => {
        const started = await api.startLink(cookie);
        const redirected = await op.authorize(started.authorizeUrl);
        redirected.searchParams.set("state", randomBytes(32).toString("base64url"));

        await expectRefused(await api.callback(redirected.search, started.binding));
      });

      it("for a callback without a state", async () => {
        const started = await api.startLink(cookie);
        const redirected = await op.authorize(started.authorizeUrl);
        redirected.searchParams.delete("state");

        await expectRefused(await api.callback(redirected.search, started.binding));
      });

      it("for an expired state", async () => {
        const started = await api.startLink(cookie);
        const redirected = await op.authorize(started.authorizeUrl);
        // Production writes states valid for ten minutes; ageing the row stands in for waiting them out.
        await pool.query("UPDATE external_sign_in_states SET expires_at = now() - interval '1 second'");

        await expectRefused(await api.callback(redirected.search, started.binding));
      });

      it("for a state presented without its binding cookie, and leaves it usable", async () => {
        const started = await api.startLink(cookie);
        const redirected = await op.authorize(started.authorizeUrl);

        await expectRefused(await api.callback(redirected.search, null));
        const { rows } = await pool.query<{ used: boolean }>(
          "SELECT used_at IS NOT NULL AS used FROM external_sign_in_states",
        );
        expect(rows).toEqual([{ used: false }]);
      });

      it("for a state presented with another browser's binding", async () => {
        const started = await api.startLink(cookie);
        const redirected = await op.authorize(started.authorizeUrl);

        await expectRefused(await api.callback(redirected.search, randomBytes(32).toString("base64url")));
      });

      it.each([
        ["a wrong issuer", { iss: "https://issuer.example.test" }],
        ["a wrong audience", { aud: "another-client" }],
        ["a wrong nonce", { nonce: "another-nonce" }],
        ["a signature the provider's JWKS does not verify", { foreignSignature: true }],
        ["no ID token", { omit: true }],
      ])("for a token response with %s", async (_name, overrides) => {
        op.setNextIdToken(overrides);
        await expectRefused(await api.link(cookie));
      });

      it("for a refused grant", async () => {
        op.refuseNextTokenRequest("invalid_grant");
        await expectRefused(await api.link(cookie));
      });

      it("when the session that started the link was revoked before the callback", async () => {
        const started = await api.startLink(cookie);
        const redirected = await op.authorize(started.authorizeUrl);
        const revoked = await runAsSystem("test", () =>
          withTransaction(pool, (client) => revokeUserSession(client, user.id, sessionId)),
        );
        expect(revoked).toBe(true);

        await expectRefused(await api.callback(redirected.search, started.binding));
      });

      it("when the tenant was suspended before the callback", async () => {
        const admin = await makeUser("admin@example.com", "admin");
        const started = await api.startLink(cookie);
        const redirected = await op.authorize(started.authorizeUrl);
        await runAsSystem("test", () =>
          withTransaction(pool, (client) => suspendAccount(client, { actorUserId: admin.id, targetUserId: user.id })),
        );

        await expectRefused(await api.callback(redirected.search, started.binding));
      });
    });

    it("answers external_identity_in_use for an identity another account holds, and keeps the first link", async () => {
      const first = await makeUser("first@example.com");
      await makeUser("second@example.com");
      const firstSession = await api.webSession("first@example.com");
      const secondSession = await api.webSession("second@example.com");
      op.setNextIdToken({ sub: "shared-subject" });
      expect((await api.link(firstSession.cookie)).result).toBe("linked");

      op.setNextIdToken({ sub: "shared-subject" });
      const answer = await api.link(secondSession.cookie);

      expect(answer.status).toBe(303);
      expect(answer.result).toBe("external_identity_in_use");
      expect(answer.setCookie).toBe(CLEARED_BINDING);
      expect((await identities()).map((row) => [row.user_id, row.subject])).toEqual([[first.id, "shared-subject"]]);
      // Only the first link's notice: the refused one rolled back and tells nobody.
      expect(notices.notices.map((notice) => notice.to)).toEqual(["first@example.com"]);
    });

    it("answers external_provider_already_linked for a second identity of the same provider", async () => {
      await makeUser("person@example.com");
      const { cookie } = await api.webSession("person@example.com");
      op.setNextIdToken({ sub: "subject-a" });
      expect((await api.link(cookie)).result).toBe("linked");

      op.setNextIdToken({ sub: "subject-b" });
      const answer = await api.link(cookie);

      expect(answer.result).toBe("external_provider_already_linked");
      expect((await identities()).map((row) => row.subject)).toEqual(["subject-a"]);
      expect(notices.notices).toHaveLength(1);
    });

    it("redirects with external_sign_in_cancelled when the provider answers an error, without redeeming anything", async () => {
      await makeUser("person@example.com");
      const { cookie } = await api.webSession("person@example.com");
      const tokenRequests = op.tokenRequestCount();

      const answer = await api.link(cookie, { error: "access_denied" });

      expect(answer.status).toBe(303);
      expect(answer.result).toBe("external_sign_in_cancelled");
      expect(answer.setCookie).toBe(CLEARED_BINDING);
      expect(op.tokenRequestCount()).toBe(tokenRequests);
      expect(await identities()).toEqual([]);
      expect(notices.notices).toEqual([]);
    });

    describe("tells the account's address about the link", () => {
      it("with one externalIdentityLinked notice in Czech for a cs account, after the commit", async () => {
        await makeUser("person@example.com", undefined, "cs");
        const { cookie } = await api.webSession("person@example.com");
        op.setNextIdToken({ sub: "google-subject-1", email: "person@gmail.example" });

        const answer = await api.link(cookie);

        expect(answer.result).toBe("linked");
        expect(notices.notices).toEqual([
          { to: "person@example.com", kind: "externalIdentityLinked", provider: "google", locale: "cs" },
        ]);
        await vi.waitFor(() => expect(notices.sent()).toHaveLength(1));
        const [mail] = notices.sent();
        expect(mail?.to).toBe("person@example.com");
        expect(mail?.subject).toBe("K vašemu účtu bylo přidáno přihlašování přes Google");
        expect(mail?.text).toContain("ihned si změňte heslo a v nastavení účtu zkontrolujte způsoby přihlášení");
      });

      it.each([["en"], ["de"]])("in English for an account with locale %s", async (locale) => {
        await makeUser("person@example.com", undefined, locale);
        const { cookie } = await api.webSession("person@example.com");

        expect((await api.link(cookie)).result).toBe("linked");

        await vi.waitFor(() => expect(notices.sent()).toHaveLength(1));
        const [mail] = notices.sent();
        expect(mail?.subject).toBe("Sign-in with Google was added to your account");
        expect(mail?.text).toContain("change your password right away and review your sign-in methods");
      });

      it("and still answers linked when the mail cannot be sent", async () => {
        await server.close();
        notices = noticeRecorder({ failing: true });
        server = await listen(listenerWith(pool, { externalIdentityNoticeMailer: notices.mailer }));
        const user = await makeUser("person@example.com");
        const { cookie } = await api.webSession("person@example.com");

        const answer = await api.link(cookie);

        expect(answer.result).toBe("linked");
        expect((await identities()).map((row) => row.user_id)).toEqual([user.id]);
        await vi.waitFor(() => expect(notices.sent()).toHaveLength(1));
      });
    });
  });
});

interface SessionRowView {
  user_id: string;
  platform: string;
  device_kind: string | null;
  device_name: string | null;
}

async function sessionRows(): Promise<SessionRowView[]> {
  const { rows } = await pool.query<SessionRowView>(
    "SELECT user_id, platform, device_kind, device_name FROM sessions ORDER BY created_at, id",
  );
  return rows;
}

async function userCount(): Promise<number> {
  const { rows } = await pool.query<{ count: number }>("SELECT count(*)::int AS count FROM users");
  return rows[0]?.count ?? -1;
}

const MAC_SAFARI =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15";

describe("external sign-in: signing in to the web with a linked identity", () => {
  let server: Listening;
  const api = createApi(() => server.base);

  beforeEach(async () => {
    await resetDatabase(pool);
    server = await listen(listenerWith(pool));
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await server.close();
  });

  /** Links `subject` to a new user through the link flow and returns the user and how many sessions exist. */
  async function linkedUser(email: string, subject: string): Promise<UserRow> {
    const user = await makeUser(email);
    const { cookie } = await api.webSession(email);
    op.setNextIdToken({ sub: subject });
    expect((await api.link(cookie)).result).toBe("linked");
    return user;
  }

  it("starts a sign-in without a session and writes a state of nobody", async () => {
    const res = await api.start({}, SIGN_IN_BODY);

    expect(res.status).toBe(200);
    expect(cookieValue(res, EXTERNAL_SIGN_IN_COOKIE_NAME)).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const { rows } = await pool.query<{ purpose: string; user_id: string | null; session_id: string | null }>(
      "SELECT purpose, user_id, session_id FROM external_sign_in_states",
    );
    expect(rows).toEqual([{ purpose: "signIn", user_id: null, session_id: null }]);
  });

  it("signs the identity's user in to a new web session, sets its cookie and marks the identity used", async () => {
    const user = await linkedUser("person@example.com", "google-subject-1");
    const sessionsBefore = await sessionRows();
    const { rows: before } = await pool.query<{ last_used_at: Date | null }>(
      "SELECT last_used_at FROM user_external_identities",
    );
    expect(before).toEqual([{ last_used_at: null }]);
    op.setNextIdToken({ sub: "google-subject-1" });

    const answer = await api.signIn({ "User-Agent": MAC_SAFARI });

    expect(answer.status).toBe(303);
    expect(answer.location?.href).toBe(`${APP_BASE_URL}/?page=external-sign-in&result=signedIn`);
    expect(answer.referrerPolicy).toBe("no-referrer");
    expect(answer.cookies).toHaveLength(2);
    expect(answer.cookies[0]).toBe(CLEARED_BINDING);
    expect(answer.cookies[1]).toMatch(
      new RegExp(`^${SESSION_COOKIE_NAME}=[^;]+; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=31536000$`),
    );
    const sessionCookie = answer.cookies[1]?.split(";")[0] ?? "";
    const current = await fetch(`${server.base}/api/auth/session`, { headers: { Cookie: sessionCookie } });
    expect(current.status).toBe(200);
    const body = z
      .object({ user: z.object({ id: z.string() }), session: z.object({ platform: z.string() }) })
      .parse(await current.json());
    expect(body).toEqual({ user: { id: user.id }, session: { platform: "web" } });
    const sessionsAfter = await sessionRows();
    expect(sessionsAfter.slice(0, sessionsBefore.length)).toEqual(sessionsBefore);
    expect(sessionsAfter.slice(sessionsBefore.length)).toEqual([
      {
        user_id: user.id,
        platform: "web",
        device_kind: "browser",
        device_name: deviceFromUserAgent(MAC_SAFARI).deviceName,
      },
    ]);
    const { rows: after } = await pool.query<{ used: boolean }>(
      "SELECT last_used_at IS NOT NULL AS used FROM user_external_identities",
    );
    expect(after).toEqual([{ used: true }]);
  });

  it("refuses an identity nobody linked and creates no session and no user", async () => {
    await linkedUser("person@example.com", "google-subject-1");
    const sessions = await sessionRows();
    const users = await userCount();
    op.setNextIdToken({ sub: "nobody-linked-this" });

    const answer = await api.signIn();

    expect(answer.status).toBe(303);
    expect(answer.location?.href).toBe(`${APP_BASE_URL}/?page=external-sign-in&result=external_sign_in_refused`);
    expect(answer.cookies).toEqual([CLEARED_BINDING]);
    expect(await sessionRows()).toEqual(sessions);
    expect(await userCount()).toBe(users);
  });

  it("signs nobody in when the token's email is an account's email but the identity is not linked", async () => {
    await makeUser("person@example.com");
    op.setNextIdToken({ sub: "unlinked-subject", email: "person@example.com" });

    const answer = await api.signIn();

    expect(answer.result).toBe("external_sign_in_refused");
    expect(answer.cookies).toEqual([CLEARED_BINDING]);
    expect(await sessionRows()).toEqual([]);
    expect(await userCount()).toBe(1);
  });

  it("refuses a linked identity whose tenant is suspended, creates no session and leaves the identity unused", async () => {
    const user = await linkedUser("person@example.com", "google-subject-1");
    const admin = await makeUser("admin@example.com", "admin");
    await runAsSystem("test", () =>
      withTransaction(pool, (client) => suspendAccount(client, { actorUserId: admin.id, targetUserId: user.id })),
    );
    const sessions = await sessionRows();
    op.setNextIdToken({ sub: "google-subject-1" });

    const answer = await api.signIn();

    expect(answer.result).toBe("external_sign_in_refused");
    expect(answer.cookies).toEqual([CLEARED_BINDING]);
    expect(await sessionRows()).toEqual(sessions);
    const { rows } = await pool.query<{ used: boolean }>(
      "SELECT last_used_at IS NOT NULL AS used FROM user_external_identities",
    );
    expect(rows).toEqual([{ used: false }]);
  });

  it("refuses an identity unlinked while its session was being issued and keeps no session", async () => {
    await linkedUser("person@example.com", "google-subject-1");
    const sessions = await sessionRows();
    op.setNextIdToken({ sub: "google-subject-1" });
    // Raw DDL: no API can unlink inside the sign-in's own transaction. The trigger deletes the identity at the
    // session insert, between the identity lookup and the `last_used_at` write, only for this test's user agent.
    await pool.query(`CREATE FUNCTION test_unlink_during_sign_in() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.user_agent = 'unlink-during-sign-in' THEN
          DELETE FROM user_external_identities WHERE user_id = NEW.user_id;
        END IF;
        RETURN NEW;
      END $$`);
    await pool.query(
      "CREATE TRIGGER test_unlink_during_sign_in BEFORE INSERT ON sessions FOR EACH ROW EXECUTE FUNCTION test_unlink_during_sign_in()",
    );
    let failure: { error: unknown } | undefined;
    try {
      const answer = await api.signIn({ "User-Agent": "unlink-during-sign-in" });

      expect(answer.result).toBe("external_sign_in_refused");
      expect(answer.cookies).toEqual([CLEARED_BINDING]);
      expect(await sessionRows()).toEqual(sessions);
      // The rollback also undid the trigger's delete.
      const { rows } = await pool.query<{ used: boolean }>(
        "SELECT last_used_at IS NOT NULL AS used FROM user_external_identities",
      );
      expect(rows).toEqual([{ used: false }]);
    } catch (error) {
      failure = { error };
    }
    try {
      await pool.query("DROP TRIGGER test_unlink_during_sign_in ON sessions");
      await pool.query("DROP FUNCTION test_unlink_during_sign_in()");
    } catch (error) {
      if (failure) throw new AggregateError([failure.error, error], "Test and cleanup failed", { cause: error });
      throw error;
    }
    if (failure) throw failure.error;
  });

  it("refuses a sign-in state presented without its binding cookie and signs nobody in", async () => {
    await linkedUser("person@example.com", "google-subject-1");
    const sessions = await sessionRows();
    const res = await api.start({}, SIGN_IN_BODY);
    const { authorizeUrl } = startBody.parse(await res.json());
    op.setNextIdToken({ sub: "google-subject-1" });
    const redirected = await op.authorize(authorizeUrl);

    const answer = await api.callback(redirected.search, null);

    expect(answer.result).toBe("external_sign_in_failed");
    expect(await sessionRows()).toEqual(sessions);
  });
});

const HANDOFF_PATH = "/api/auth/external/handoff";
const FINISH_PATH = "/api/auth/external/finish";
const IPHONE = {
  deviceId: "6f1c2b9e-3d4a-4f5b-8c7d-9e0f1a2b3c4d",
  deviceName: "Test iPhone",
  deviceKind: "iphone",
  osVersion: "18.1",
  appVersion: "1.0.0",
};

function newVerifier(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

interface AppAnswer {
  status: number;
  location: URL | null;
  cookies: string[];
  referrerPolicy: string | null;
  cacheControl: string | null;
}

const exchangeBody = z.object({
  token: z.string(),
  user: z.object({ id: z.string(), email: z.string(), role: z.string() }),
});

describe("external sign-in: iOS and macOS apps through the handoff", () => {
  let server: Listening;
  const api = createApi(() => server.base);

  beforeEach(async () => {
    await resetDatabase(pool);
    server = await listen(listenerWith(pool));
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await server.close();
  });

  const nativeStart = (
    platform: "ios" | "macos" | "android",
    challenge: string,
    headers: Record<string, string> = {},
    purpose: "signIn" | "link" = "signIn",
  ) => api.start(headers, { provider: "google", purpose, platform, handoffChallenge: challenge });

  /** Presents the provider's redirect without any cookie, as the system browser sheet of an app does. */
  async function appCallback(search: string): Promise<AppAnswer> {
    const res = await fetch(`${server.base}${CALLBACK_PATH}${search}`, { redirect: "manual" });
    const locationHeader = res.headers.get("location");
    return {
      status: res.status,
      location: locationHeader === null ? null : new URL(locationHeader),
      cookies: res.headers.getSetCookie(),
      referrerPolicy: res.headers.get("referrer-policy"),
      cacheControl: res.headers.get("cache-control"),
    };
  }

  /** Starts an app's sign-in, lets the provider answer for `subject`, and presents the redirect. */
  async function appSignIn(
    subject: string,
    platform: "ios" | "macos" | "android" = "ios",
  ): Promise<{ answer: AppAnswer; verifier: string }> {
    const { verifier, challenge } = newVerifier();
    const res = await nativeStart(platform, challenge);
    expect(res.status).toBe(200);
    const { authorizeUrl } = startBody.parse(await res.json());
    op.setNextIdToken({ sub: subject });
    const redirected = await op.authorize(authorizeUrl);
    return { answer: await appCallback(redirected.search), verifier };
  }

  function handoffOf(answer: AppAnswer): string {
    expect(`${answer.location?.protocol}//${answer.location?.host}${answer.location?.pathname}`).toBe(
      "alldots://sign-in",
    );
    const code = answer.location?.searchParams.get("handoff");
    if (!code) throw new Error(`expected a handoff code in ${answer.location?.href}`);
    return code;
  }

  const exchange = (body: Record<string, unknown>) =>
    fetch(`${server.base}${HANDOFF_PATH}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

  async function linkedUser(email: string, subject: string): Promise<UserRow> {
    const user = await makeUser(email);
    const { cookie } = await api.webSession(email);
    op.setNextIdToken({ sub: subject });
    expect((await api.link(cookie)).result).toBe("linked");
    return user;
  }

  async function identityUsed(): Promise<boolean[]> {
    const { rows } = await pool.query<{ used: boolean }>(
      "SELECT last_used_at IS NOT NULL AS used FROM user_external_identities ORDER BY created_at",
    );
    return rows.map((row) => row.used);
  }

  describe(`POST ${START_PATH}`, () => {
    it("starts an app's sign-in without a session, sets no cookie and stores the challenge instead of a binding", async () => {
      const { challenge } = newVerifier();

      const res = await nativeStart("macos", challenge);

      expect(res.status).toBe(200);
      expect(res.headers.get("set-cookie")).toBeNull();
      const { rows } = await pool.query<{
        platform: string;
        handoff_challenge: string | null;
        browser_binding_hash: string | null;
      }>("SELECT platform, handoff_challenge, browser_binding_hash FROM external_sign_in_states");
      expect(rows).toEqual([{ platform: "macos", handoff_challenge: challenge, browser_binding_hash: null }]);
    });

    it.each([
      ["without a handoffChallenge", undefined],
      ["with a handoffChallenge that is not an S256 challenge", "too-short"],
    ])("answers 400 validation_failed for an app's start %s and writes no state", async (_name, challenge) => {
      const res = await api.start(
        {},
        { provider: "google", purpose: "signIn", platform: "ios", handoffChallenge: challenge },
      );

      expect(res.status).toBe(400);
      const body = z.object({ code: z.string(), details: z.object({ field: z.string() }) }).parse(await res.json());
      expect(body).toEqual({ code: "validation_failed", details: { field: "handoffChallenge" } });
      expect(await stateCount()).toBe(0);
    });

    it("answers 400 validation_failed for a web start that carries a handoffChallenge", async () => {
      const res = await api.start({}, { ...SIGN_IN_BODY, handoffChallenge: newVerifier().challenge });

      expect(res.status).toBe(400);
      expect(errorBody.parse(await res.json()).code).toBe("validation_failed");
      expect(await stateCount()).toBe(0);
    });

    it("answers 401 for an app's link without a session", async () => {
      const res = await nativeStart("ios", newVerifier().challenge, {}, "link");
      expect(res.status).toBe(401);
      expect(await stateCount()).toBe(0);
    });

    it.each([
      ["a web session", "web"],
      ["a Bearer session of the other app platform", "macos"],
    ] as const)("answers 401 for an iOS link with %s", async (_name, sessionPlatform) => {
      await makeUser("person@example.com");
      const headers: Record<string, string> =
        sessionPlatform === "web"
          ? { Cookie: (await api.webSession("person@example.com")).cookie }
          : await bearer("person@example.com", sessionPlatform);

      const res = await nativeStart("ios", newVerifier().challenge, headers, "link");

      expect(res.status).toBe(401);
      expect(await stateCount()).toBe(0);
    });
  });

  async function bearer(email: string, platform: "ios" | "macos"): Promise<Record<string, string>> {
    const res = await fetch(`${server.base}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password: PASSWORD, platform }),
    });
    expect(res.status).toBe(200);
    return { Authorization: `Bearer ${tokenBody.parse(await res.json()).token}` };
  }

  describe(`an app's link and re-authentication: the callback, then POST ${FINISH_PATH}`, () => {
    const REFUSED = { error: { code: "external_sign_in_failed" } };

    const finish = (headers: Record<string, string>, body: Record<string, unknown>) =>
      fetch(`${server.base}${FINISH_PATH}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify(body),
      });

    /**
     * Starts an app's `purpose` flow with its Bearer session, lets the provider answer for `subject` and presents the
     * redirect to the callback without any cookie, as whoever completes the provider's page does.
     */
    async function appFlow(
      purpose: "link" | "reauthenticate",
      headers: Record<string, string>,
      subject: string,
    ): Promise<{ answer: AppAnswer; verifier: string }> {
      const { verifier, challenge } = newVerifier();
      const res = await api.start(headers, {
        provider: "google",
        purpose,
        platform: "ios",
        handoffChallenge: challenge,
      });
      expect(res.status).toBe(200);
      expect(res.headers.get("set-cookie")).toBeNull();
      op.setNextIdToken({
        sub: subject,
        ...(purpose === "reauthenticate" ? { authTime: Math.floor(Date.now() / 1000) } : {}),
      });
      const redirected = await op.authorize(startBody.parse(await res.json()).authorizeUrl);
      return { answer: await appCallback(redirected.search), verifier };
    }

    function completionOf(answer: AppAnswer): string {
      expect(`${answer.location?.protocol}//${answer.location?.host}${answer.location?.pathname}`).toBe(
        "alldots://sign-in",
      );
      expect([...(answer.location?.searchParams.keys() ?? [])]).toEqual(["completion"]);
      const code = answer.location?.searchParams.get("completion");
      if (!code) throw new Error(`expected a completion code in ${answer.location?.href}`);
      expect(code).toMatch(/^[A-Za-z0-9_-]{43}$/);
      return code;
    }

    async function markedSessions(): Promise<string[]> {
      const { rows } = await pool.query<{ id: string }>(
        "SELECT id FROM sessions WHERE reauthenticated_at IS NOT NULL ORDER BY id",
      );
      return rows.map((row) => row.id);
    }

    async function completionRows(): Promise<number> {
      const { rows } = await pool.query<{ n: number }>("SELECT count(*)::int AS n FROM external_sign_in_completions");
      return rows[0]?.n ?? -1;
    }

    async function expectRefused(res: Response): Promise<void> {
      expect({ status: res.status, body: await res.json() }).toEqual({ status: 400, body: REFUSED });
    }

    it("writes no identity in the callback, answers a completion code and stores only its hash", async () => {
      await makeUser("person@example.com");

      const { answer } = await appFlow("link", await bearer("person@example.com", "ios"), "google-subject-1");

      expect(answer.status).toBe(302);
      expect(answer.cookies).toEqual([]);
      expect(answer.referrerPolicy).toBe("no-referrer");
      expect(answer.cacheControl).toBe("no-store");
      const code = completionOf(answer);
      expect(await identities()).toEqual([]);
      const { rows } = await pool.query<{ code_hash: string; purpose: string; platform: string }>(
        "SELECT code_hash, purpose, platform FROM external_sign_in_completions",
      );
      expect(rows).toEqual([{ code_hash: expect.not.stringContaining(code), purpose: "link", platform: "ios" }]);
    });

    it("links the identity once the app finishes with its verifier and session, and tells the account's address", async () => {
      await server.close();
      const notices = noticeRecorder();
      server = await listen(listenerWith(pool, { externalIdentityNoticeMailer: notices.mailer }));
      const user = await makeUser("person@example.com", undefined, "cs");
      const headers = await bearer("person@example.com", "ios");
      const { answer, verifier } = await appFlow("link", headers, "google-subject-1");
      const completion = completionOf(answer);
      expect(notices.notices).toEqual([]);

      const res = await finish(headers, { completion, handoffVerifier: verifier, platform: "ios" });

      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true });
      expect(await identities()).toEqual([
        expect.objectContaining({ user_id: user.id, subject: "google-subject-1", provider: "google" }),
      ]);
      expect(notices.notices).toEqual([
        { to: "person@example.com", kind: "externalIdentityLinked", provider: "google", locale: "cs" },
      ]);
      expect(await completionRows()).toBe(0);
      await expectRefused(await finish(headers, { completion, handoffVerifier: verifier, platform: "ios" }));
      expect(await identities()).toHaveLength(1);
    });

    interface FinishAttempt {
      headers: Record<string, string>;
      completion: string;
      handoffVerifier: string;
    }

    it.each<[string, (genuine: FinishAttempt, other: Record<string, string>) => FinishAttempt]>([
      ["another verifier", (genuine) => ({ ...genuine, handoffVerifier: newVerifier().verifier })],
      ["another account's session", (genuine, other) => ({ ...genuine, headers: other })],
      ["a code nobody issued", (genuine) => ({ ...genuine, completion: newVerifier().verifier })],
    ])("refuses a finish with %s, links nothing and leaves the code to its own app", async (_name, attempt) => {
      await makeUser("person@example.com");
      await makeUser("other@example.com");
      const own = await bearer("person@example.com", "ios");
      const other = await bearer("other@example.com", "ios");
      const { answer, verifier } = await appFlow("link", own, "google-subject-1");
      const genuine = { headers: own, completion: completionOf(answer), handoffVerifier: verifier };
      const refused = attempt(genuine, other);

      await expectRefused(
        await finish(refused.headers, {
          completion: refused.completion,
          handoffVerifier: refused.handoffVerifier,
          platform: "ios",
        }),
      );

      expect(await identities()).toEqual([]);
      const genuineAnswer = await finish(own, {
        completion: genuine.completion,
        handoffVerifier: genuine.handoffVerifier,
        platform: "ios",
      });
      expect(genuineAnswer.status).toBe(200);
      expect(await identities()).toHaveLength(1);
    });

    it("refuses a code older than two minutes", async () => {
      await makeUser("person@example.com");
      const headers = await bearer("person@example.com", "ios");
      const { answer, verifier } = await appFlow("link", headers, "google-subject-1");
      // Production writes completions valid for two minutes; ageing the row stands in for waiting them out.
      await pool.query("UPDATE external_sign_in_completions SET expires_at = now() - interval '1 second'");

      await expectRefused(
        await finish(headers, { completion: completionOf(answer), handoffVerifier: verifier, platform: "ios" }),
      );

      expect(await identities()).toEqual([]);
    });

    it("answers 401 for a finish without a session, or with a session of another platform than the body's", async () => {
      await makeUser("person@example.com");
      const headers = await bearer("person@example.com", "ios");
      const { answer, verifier } = await appFlow("link", headers, "google-subject-1");
      const body = { completion: completionOf(answer), handoffVerifier: verifier, platform: "ios" };

      expect((await finish({}, body)).status).toBe(401);
      expect((await finish(await bearer("person@example.com", "macos"), body)).status).toBe(401);
      expect((await finish(headers, { ...body, platform: "macos" })).status).toBe(401);

      expect(await identities()).toEqual([]);
      expect((await finish(headers, body)).status).toBe(200);
    });

    it("answers the app the failure and stores no completion for a session revoked before the callback", async () => {
      await makeUser("person@example.com");
      const headers = await bearer("person@example.com", "ios");
      const { challenge } = newVerifier();
      const res = await api.start(headers, {
        provider: "google",
        purpose: "link",
        platform: "ios",
        handoffChallenge: challenge,
      });
      op.setNextIdToken({ sub: "google-subject-1" });
      const redirected = await op.authorize(startBody.parse(await res.json()).authorizeUrl);
      await pool.query("UPDATE sessions SET revoked_at = now()");

      const answer = await appCallback(redirected.search);

      expect(answer.location?.href).toBe("alldots://sign-in?error=external_sign_in_failed");
      expect(await completionRows()).toBe(0);
      expect(await identities()).toEqual([]);
    });

    it("marks the Bearer session and the identity only once the app finishes a re-authentication", async () => {
      const user = await linkedUser("person@example.com", "google-subject-1");
      const headers = await bearer("person@example.com", "ios");
      const { rows: sessions } = await pool.query<{ id: string }>(
        "SELECT id FROM sessions WHERE user_id = $1 AND platform = 'ios'",
        [user.id],
      );
      const { answer, verifier } = await appFlow("reauthenticate", headers, "google-subject-1");
      const completion = completionOf(answer);
      expect(await markedSessions()).toEqual([]);
      expect(await identityUsed()).toEqual([false]);

      const res = await finish(headers, { completion, handoffVerifier: verifier, platform: "ios" });

      expect({ status: res.status, body: await res.json() }).toEqual({ status: 200, body: { ok: true } });
      expect(await markedSessions()).toEqual(sessions.map((row) => row.id));
      expect(await identityUsed()).toEqual([true]);
    });

    it("refuses to mark the session when the identity belongs to another account", async () => {
      await linkedUser("owner@example.com", "google-subject-1");
      await makeUser("person@example.com");
      const headers = await bearer("person@example.com", "ios");
      const { answer, verifier } = await appFlow("reauthenticate", headers, "google-subject-1");

      await expectRefused(
        await finish(headers, { completion: completionOf(answer), handoffVerifier: verifier, platform: "ios" }),
      );

      expect(await markedSessions()).toEqual([]);
    });
  });

  it("signs in on iOS: the callback hands the app a code that its verifier redeems for a Bearer session", async () => {
    const user = await linkedUser("person@example.com", "google-subject-1");
    const sessions = await sessionRows();

    const { answer, verifier } = await appSignIn("google-subject-1");

    expect(answer.status).toBe(302);
    expect(answer.cookies).toEqual([]);
    expect(answer.referrerPolicy).toBe("no-referrer");
    expect(answer.cacheControl).toBe("no-store");
    const code = handoffOf(answer);
    expect(code).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect([...(answer.location?.searchParams.keys() ?? [])]).toEqual(["handoff"]);
    // The callback issued no session yet and stored only the code's hash.
    expect(await sessionRows()).toEqual(sessions);
    const { rows: stored } = await pool.query<{ code_hash: string; platform: string; user_id: string }>(
      "SELECT code_hash, platform, user_id FROM external_sign_in_handoffs",
    );
    expect(stored).toEqual([{ code_hash: expect.not.stringContaining(code), platform: "ios", user_id: user.id }]);
    expect(await identityUsed()).toEqual([false]);

    const res = await exchange({ handoff: code, handoffVerifier: verifier, platform: "ios", ...IPHONE });

    expect(res.status).toBe(200);
    expect(res.headers.get("set-cookie")).toBeNull();
    const body = exchangeBody.parse(await res.json());
    expect(body.user).toEqual({ id: user.id, email: "person@example.com", role: "member" });
    const current = await fetch(`${server.base}/api/auth/session`, {
      headers: { Authorization: `Bearer ${body.token}` },
    });
    expect(current.status).toBe(200);
    expect(
      z
        .object({ user: z.object({ id: z.string() }), session: z.object({ platform: z.string() }) })
        .parse(await current.json()),
    ).toEqual({ user: { id: user.id }, session: { platform: "ios" } });
    expect((await sessionRows()).slice(sessions.length)).toEqual([
      { user_id: user.id, platform: "ios", device_kind: "iphone", device_name: IPHONE.deviceName },
    ]);
    expect(await identityUsed()).toEqual([true]);
  });

  it("replaces the installation's earlier session, as the password login does", async () => {
    await linkedUser("person@example.com", "google-subject-1");
    const first = await appSignIn("google-subject-1");
    const firstRes = await exchange({
      handoff: handoffOf(first.answer),
      handoffVerifier: first.verifier,
      platform: "ios",
      ...IPHONE,
    });
    const firstToken = exchangeBody.parse(await firstRes.json()).token;
    const second = await appSignIn("google-subject-1");

    const res = await exchange({
      handoff: handoffOf(second.answer),
      handoffVerifier: second.verifier,
      platform: "ios",
      ...IPHONE,
    });

    expect(res.status).toBe(200);
    const stale = await fetch(`${server.base}/api/auth/session`, {
      headers: { Authorization: `Bearer ${firstToken}` },
    });
    expect(stale.status).toBe(401);
  });

  it("signs an Android app in through the handoff with an android Bearer session and its device", async () => {
    const user = await linkedUser("person@example.com", "google-subject-1");
    const sessions = await sessionRows();
    const { answer, verifier } = await appSignIn("google-subject-1", "android");
    const code = handoffOf(answer);
    const { rows: stored } = await pool.query<{ platform: string }>("SELECT platform FROM external_sign_in_handoffs");
    expect(stored).toEqual([{ platform: "android" }]);

    const res = await exchange({
      handoff: code,
      handoffVerifier: verifier,
      platform: "android",
      deviceId: "0b7e5c1a-2f3d-4e6a-9b8c-7d6e5f4a3b2c",
      deviceName: "Pixel",
      deviceKind: "androidPhone",
    });

    expect(res.status).toBe(200);
    expect(res.headers.get("set-cookie")).toBeNull();
    const body = exchangeBody.parse(await res.json());
    const current = await fetch(`${server.base}/api/auth/session`, {
      headers: { Authorization: `Bearer ${body.token}` },
    });
    expect(
      z
        .object({ user: z.object({ id: z.string() }), session: z.object({ platform: z.string() }) })
        .parse(await current.json()),
    ).toEqual({ user: { id: user.id }, session: { platform: "android" } });
    expect((await sessionRows()).slice(sessions.length)).toEqual([
      { user_id: user.id, platform: "android", device_kind: "androidPhone", device_name: "Pixel" },
    ]);
  });

  it("answers 400 validation_failed for an Android exchange with an iPhone deviceKind and keeps the code", async () => {
    await linkedUser("person@example.com", "google-subject-1");
    const sessions = await sessionRows();
    const { answer, verifier } = await appSignIn("google-subject-1", "android");
    const code = handoffOf(answer);

    const res = await exchange({ handoff: code, handoffVerifier: verifier, platform: "android", ...IPHONE });

    expect(res.status).toBe(400);
    const refused = z.object({ code: z.string(), details: z.object({ field: z.string() }) }).parse(await res.json());
    expect(refused).toEqual({ code: "validation_failed", details: { field: "deviceKind" } });
    expect(await sessionRows()).toEqual(sessions);
    expect((await exchange({ handoff: code, handoffVerifier: verifier, platform: "android" })).status).toBe(200);
  });

  describe(`POST ${HANDOFF_PATH} refuses with 401 unauthorized and issues no session`, () => {
    let user: UserRow;
    let code: string;
    let verifier: string;
    let sessions: SessionRowView[];

    beforeEach(async () => {
      user = await linkedUser("person@example.com", "google-subject-1");
      const signedIn = await appSignIn("google-subject-1");
      code = handoffOf(signedIn.answer);
      verifier = signedIn.verifier;
      sessions = await sessionRows();
    });

    async function expectRefused(body: Record<string, unknown>): Promise<void> {
      const res = await exchange(body);
      expect(res.status).toBe(401);
      expect(errorBody.parse(await res.json()).code).toBe("unauthorized");
      expect(await sessionRows()).toEqual(sessions);
    }

    it("for a code redeemed a second time", async () => {
      expect((await exchange({ handoff: code, handoffVerifier: verifier, platform: "ios" })).status).toBe(200);
      sessions = await sessionRows();
      await expectRefused({ handoff: code, handoffVerifier: verifier, platform: "ios" });
    });

    it("for a code older than two minutes", async () => {
      // Production writes handoffs valid for two minutes; ageing the row stands in for waiting them out.
      await pool.query("UPDATE external_sign_in_handoffs SET expires_at = now() - interval '1 second'");
      await expectRefused({ handoff: code, handoffVerifier: verifier, platform: "ios" });
    });

    it("for another verifier, and the code stays redeemable by its own", async () => {
      await expectRefused({ handoff: code, handoffVerifier: newVerifier().verifier, platform: "ios" });
      expect((await exchange({ handoff: code, handoffVerifier: verifier, platform: "ios" })).status).toBe(200);
    });

    it("for another platform", async () => {
      await expectRefused({ handoff: code, handoffVerifier: verifier, platform: "macos" });
    });

    it("for an unknown code", async () => {
      await expectRefused({
        handoff: randomBytes(32).toString("base64url"),
        handoffVerifier: verifier,
        platform: "ios",
      });
    });

    it("for a tenant suspended after the callback, and leaves the identity unused", async () => {
      const admin = await makeUser("admin@example.com", "admin");
      await runAsSystem("test", () =>
        withTransaction(pool, (client) => suspendAccount(client, { actorUserId: admin.id, targetUserId: user.id })),
      );
      sessions = await sessionRows();
      await expectRefused({ handoff: code, handoffVerifier: verifier, platform: "ios" });
      expect(await identityUsed()).toEqual([false]);
    });
  });

  it.each([
    ["the web platform", { platform: "web" }],
    ["a missing handoff", { handoff: undefined }],
    ["an overlong verifier", { handoffVerifier: "v".repeat(129) }],
  ])("answers 400 validation_failed for an exchange with %s", async (_name, override) => {
    const res = await exchange({ handoff: "code", handoffVerifier: "verifier", platform: "ios", ...override });
    expect(res.status).toBe(400);
    expect(errorBody.parse(await res.json()).code).toBe("validation_failed");
  });

  describe("a refused app callback redirects to alldots://sign-in with the error", () => {
    it("for an identity nobody linked, with no handoff written", async () => {
      await makeUser("person@example.com");
      const { answer } = await appSignIn("nobody-linked-this");

      expect(answer.location?.href).toBe("alldots://sign-in?error=external_sign_in_refused");
      expect(answer.cookies).toEqual([]);
      const { rows } = await pool.query<{ n: number }>("SELECT count(*)::int AS n FROM external_sign_in_handoffs");
      expect(rows[0]?.n).toBe(0);
    });

    it("for a suspended tenant", async () => {
      const user = await linkedUser("person@example.com", "google-subject-1");
      const admin = await makeUser("admin@example.com", "admin");
      await runAsSystem("test", () =>
        withTransaction(pool, (client) => suspendAccount(client, { actorUserId: admin.id, targetUserId: user.id })),
      );

      const { answer } = await appSignIn("google-subject-1");

      expect(answer.location?.href).toBe("alldots://sign-in?error=external_sign_in_refused");
    });

    it("for a sign-in the person cancelled at the provider", async () => {
      const res = await nativeStart("ios", newVerifier().challenge);
      const redirected = await op.authorize(startBody.parse(await res.json()).authorizeUrl, { error: "access_denied" });

      const answer = await appCallback(redirected.search);

      expect(answer.status).toBe(302);
      expect(answer.location?.href).toBe("alldots://sign-in?error=external_sign_in_cancelled");
      expect(answer.cookies).toEqual([]);
    });

    it("for an app's state that expired, though it can no longer be used", async () => {
      await linkedUser("person@example.com", "google-subject-1");
      const res = await nativeStart("ios", newVerifier().challenge);
      op.setNextIdToken({ sub: "google-subject-1" });
      const redirected = await op.authorize(startBody.parse(await res.json()).authorizeUrl);
      // Production writes states valid for ten minutes; ageing the row stands in for waiting them out.
      await pool.query(
        "UPDATE external_sign_in_states SET expires_at = now() - interval '1 second' WHERE platform = 'ios'",
      );

      const answer = await appCallback(redirected.search);

      expect(answer.location?.href).toBe("alldots://sign-in?error=external_sign_in_failed");
      expect(answer.cookies).toEqual([]);
    });

    it("for an identity unlinked while the callback waited for the user's lock", async () => {
      const user = await linkedUser("person@example.com", "google-subject-1");
      const res = await nativeStart("ios", newVerifier().challenge);
      op.setNextIdToken({ sub: "google-subject-1" });
      const redirected = await op.authorize(startBody.parse(await res.json()).authorizeUrl);
      // A dedicated connection holds the user's row the way a concurrent account change does, so the callback finds
      // the identity, then waits for the user lock while the identity is deleted and committed.
      const holder = await pool.connect();
      let committed = false;
      try {
        await holder.query("BEGIN");
        await holder.query("SELECT id FROM users WHERE id = $1 FOR UPDATE", [user.id]);
        const { rows } = await holder.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
        const holderPid = rows[0]?.pid ?? -1;
        const answering = appCallback(redirected.search);
        await waitUntilBlockedBy(holderPid);
        await holder.query("DELETE FROM user_external_identities WHERE user_id = $1", [user.id]);
        await holder.query("COMMIT");
        committed = true;

        const answer = await answering;

        expect(answer.location?.href).toBe("alldots://sign-in?error=external_sign_in_refused");
        const { rows: handoffs } = await pool.query<{ n: number }>(
          "SELECT count(*)::int AS n FROM external_sign_in_handoffs",
        );
        expect(handoffs[0]?.n).toBe(0);
      } finally {
        if (!committed) await holder.query("ROLLBACK");
        holder.release();
      }
    });
  });

  it("answers a used or unbound web state on the web, never through the app", async () => {
    await makeUser("person@example.com");
    const { cookie } = await api.webSession("person@example.com");
    const started = await api.startLink(cookie);
    const redirected = await op.authorize(started.authorizeUrl);

    const unbound = await appCallback(redirected.search);
    expect(unbound.location?.href).toBe(`${APP_BASE_URL}/?page=external-sign-in&result=external_sign_in_failed`);

    expect((await api.callback(redirected.search, started.binding)).result).toBe("linked");
    const replayed = await appCallback(redirected.search);
    expect(replayed.location?.href).toBe(`${APP_BASE_URL}/?page=external-sign-in&result=external_sign_in_failed`);
  });
});

const INVITEE = "invitee@example.com";

describe("external sign-in: accepting an invitation with an external identity", () => {
  let server: Listening;
  const api = createApi(() => server.base);
  let admin: UserRow;
  // Provisioning refuses a pool that bypasses row-level security, so the listener runs as the API's own role.
  let dataPool: Pool;

  beforeAll(async () => {
    dataPool = await createRuntimeRolePool(pool, "alldots_data");
  });

  afterAll(async () => {
    await dataPool.end();
  });

  let notices: NoticeRecorder;

  beforeEach(async () => {
    await resetDatabase(pool);
    notices = noticeRecorder();
    server = await listen(listenerWith(dataPool, { externalIdentityNoticeMailer: notices.mailer }));
    admin = await makeUser("admin@example.com", "admin");
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await server.close();
  });

  async function invite(email = INVITEE): Promise<{ id: string; token: string }> {
    const created = await runAsSystem("test", () =>
      withTransaction(pool, (client) =>
        createInvite(client, { email, invitedBy: admin.id, appBaseUrl: APP_BASE_URL, mailer: null }),
      ),
    );
    const token = new URLSearchParams(new URL(created.inviteUrl).hash.slice(1)).get("token");
    if (!token) throw new Error("expected an invitation token");
    return { id: created.invite.id, token };
  }

  const acceptBody = (token: string, extra: Record<string, unknown> = {}) => ({
    provider: "google",
    purpose: "acceptInvitation",
    platform: "web",
    invitationToken: token,
    ...extra,
  });

  /** Starts an acceptance on the web, lets the provider answer, and returns the redirect and its binding. */
  async function startWebAcceptance(
    token: string,
    idToken: Parameters<TestOidcProvider["setNextIdToken"]>[0],
    extra: Record<string, unknown> = {},
  ): Promise<{ search: string; binding: string }> {
    const res = await api.start({}, acceptBody(token, extra));
    expect(res.status).toBe(200);
    op.setNextIdToken(idToken);
    const redirected = await op.authorize(startBody.parse(await res.json()).authorizeUrl);
    return { search: redirected.search, binding: cookieValue(res, EXTERNAL_SIGN_IN_COOKIE_NAME) };
  }

  interface Counts {
    tenants: number;
    users: number;
    identities: number;
    acceptedInvites: number;
  }

  async function counts(): Promise<Counts> {
    const { rows } = await pool.query<Counts>(
      `SELECT (SELECT count(*)::int FROM tenants) AS tenants,
              (SELECT count(*)::int FROM users) AS users,
              (SELECT count(*)::int FROM user_external_identities) AS identities,
              (SELECT count(*)::int FROM invites WHERE accepted_at IS NOT NULL) AS "acceptedInvites"`,
    );
    const row = rows[0];
    if (!row) throw new Error("expected one row of counts");
    return row;
  }

  async function invitee(): Promise<{
    id: string;
    password_hash: string | null;
    display_name: string | null;
    status: string;
  } | null> {
    const { rows } = await pool.query<{
      id: string;
      password_hash: string | null;
      display_name: string | null;
      status: string;
    }>(
      `SELECT u.id, u.password_hash, u.display_name, t.status
         FROM users u JOIN tenants t ON t.id = u.tenant_id
        WHERE u.email = $1`,
      [INVITEE],
    );
    return rows[0] ?? null;
  }

  it("creates an active account with the invitation's address and no password, links the identity and signs in", async () => {
    const { id: inviteId, token } = await invite();
    const { search, binding } = await startWebAcceptance(
      token,
      { sub: "google-invitee", email: "someone-else@provider.example" },
      { displayName: "  Nova  " },
    );

    const answer = await api.callback(search, binding);

    expect(answer.status).toBe(303);
    expect(answer.location?.href).toBe(`${APP_BASE_URL}/?page=external-sign-in&result=invitationAccepted`);
    expect(answer.cookies[0]).toBe(CLEARED_BINDING);
    expect(answer.cookies[1]).toMatch(new RegExp(`^${SESSION_COOKIE_NAME}=[^;]+; Path=/; HttpOnly; Secure`));
    const account = await invitee();
    expect(account).toEqual({ id: expect.any(String), password_hash: null, display_name: "Nova", status: "active" });
    expect(await identities()).toEqual([
      {
        user_id: account?.id,
        provider: "google",
        issuer: op.issuer.href,
        subject: "google-invitee",
        email_at_provider: "someone-else@provider.example",
      },
    ]);
    const { rows: invites } = await pool.query<{ accepted: boolean }>(
      "SELECT accepted_at IS NOT NULL AS accepted FROM invites WHERE id = $1",
      [inviteId],
    );
    expect(invites).toEqual([{ accepted: true }]);
    const current = await fetch(`${server.base}/api/auth/session`, {
      headers: { Cookie: answer.cookies[1]?.split(";")[0] ?? "" },
    });
    expect(current.status).toBe(200);
    expect(
      z.object({ user: z.object({ id: z.string(), email: z.string() }) }).parse(await current.json()).user,
    ).toEqual({ id: account?.id, email: INVITEE });
    // The account has no password, so the password login refuses it.
    const passwordLogin = await fetch(`${server.base}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: INVITEE, password: PASSWORD, platform: "web" }),
    });
    expect(passwordLogin.status).toBe(401);
    // The identity came with the invitation, not as a new sign-in method of an existing account: nothing is sent.
    expect(notices.notices).toEqual([]);
  });

  it.each([
    ["the token's name claim when the invitee chose none", { name: "Token Name" }, "Token Name"],
    ["no name when the token's name claim is not a usable display name", { name: "x".repeat(81) }, null],
    ["no name when the token carries none", {}, null],
  ])("names the account with %s", async (_name, claims, expected) => {
    const { token } = await invite();
    const { search, binding } = await startWebAcceptance(token, { sub: "google-invitee", ...claims });

    expect((await api.callback(search, binding)).result).toBe("invitationAccepted");

    expect((await invitee())?.display_name).toBe(expected);
  });

  it("accepts on iOS through a handoff that exchanges for a Bearer session", async () => {
    const { token } = await invite();
    const verifier = randomBytes(32).toString("base64url");
    const res = await api.start(
      {},
      acceptBody(token, {
        platform: "ios",
        handoffChallenge: createHash("sha256").update(verifier).digest("base64url"),
      }),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("set-cookie")).toBeNull();
    op.setNextIdToken({ sub: "google-invitee" });
    const redirected = await op.authorize(startBody.parse(await res.json()).authorizeUrl);

    const callback = await fetch(`${server.base}${CALLBACK_PATH}${redirected.search}`, { redirect: "manual" });

    expect(callback.status).toBe(302);
    expect(callback.headers.getSetCookie()).toEqual([]);
    const handoff = new URL(callback.headers.get("location") ?? "alldots://sign-in").searchParams.get("handoff");
    expect(handoff).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const exchanged = await fetch(`${server.base}/api/auth/external/handoff`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ handoff, handoffVerifier: verifier, platform: "ios", deviceKind: "iphone" }),
    });
    expect(exchanged.status).toBe(200);
    const { token: bearer, user } = z
      .object({ token: z.string(), user: z.object({ email: z.string() }) })
      .parse(await exchanged.json());
    expect(user.email).toBe(INVITEE);
    const current = await fetch(`${server.base}/api/auth/session`, { headers: { Authorization: `Bearer ${bearer}` } });
    expect(z.object({ session: z.object({ platform: z.string() }) }).parse(await current.json()).session).toEqual({
      platform: "ios",
    });
    expect((await invitee())?.password_hash).toBeNull();
    expect(notices.notices).toEqual([]);
  });

  it("refuses an unusable invitation token at the start with the 404 of the password acceptance, writing no state", async () => {
    const invitations = await listen(createInvitationRequestListener(pool, { trustProxy: false }));
    try {
      const unknown = randomBytes(32).toString("base64url");
      const passwordAnswer = await fetch(`${invitations.base}/api/invitations/accept`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: unknown, password: PASSWORD }),
      });

      const res = await api.start({}, acceptBody(unknown));

      expect(res.status).toBe(404);
      expect(passwordAnswer.status).toBe(404);
      expect(await res.json()).toEqual(await passwordAnswer.json());
      expect(await stateCount()).toBe(0);
    } finally {
      await invitations.close();
    }
  });

  it.each([
    ["without an invitationToken", { invitationToken: undefined }, "invitationToken"],
    ["with a blank displayName", { displayName: "   " }, "displayName"],
  ])("answers 400 validation_failed for an acceptance %s, writing no state", async (_name, override, field) => {
    const { token } = await invite();

    const res = await api.start({}, acceptBody(token, override));

    expect(res.status).toBe(400);
    const body = z.object({ code: z.string(), details: z.object({ field: z.string() }) }).parse(await res.json());
    expect(body).toEqual({ code: "validation_failed", details: { field } });
    expect(await stateCount()).toBe(0);
  });

  it.each([
    [
      "accepted with a password",
      async (token: string) => {
        await acceptInvitation(dataPool, { token, password: PASSWORD }, async () => undefined);
      },
    ],
    [
      "revoked",
      async (_token: string, inviteId: string) => {
        await runAsSystem("test", () => withTransaction(pool, (client) => revokeInvite(client, inviteId)));
      },
    ],
  ])("creates nothing for an invitation %s between the start and the callback", async (_name, change) => {
    const { id, token } = await invite();
    const { search, binding } = await startWebAcceptance(token, { sub: "google-invitee" });
    await change(token, id);
    const before = await counts();

    const answer = await api.callback(search, binding);

    expect(answer.result).toBe("external_sign_in_failed");
    expect(answer.cookies).toEqual([CLEARED_BINDING]);
    expect(await counts()).toEqual(before);
  });

  it("creates nothing when the invitation's address got an account between the start and the callback", async () => {
    const { token } = await invite();
    const { search, binding } = await startWebAcceptance(token, { sub: "google-invitee" });
    const holder = await makeUser(INVITEE);
    const before = await counts();

    const answer = await api.callback(search, binding);

    expect(answer.result).toBe("external_sign_in_failed");
    expect(await counts()).toEqual(before);
    expect((await invitee())?.id).toBe(holder.id);
  });

  it("refuses an identity already linked to an account and creates nothing", async () => {
    const holder = await makeUser("holder@example.com");
    const { cookie } = await api.webSession("holder@example.com");
    op.setNextIdToken({ sub: "google-subject-1" });
    expect((await api.link(cookie)).result).toBe("linked");
    const { token } = await invite();
    const { search, binding } = await startWebAcceptance(token, { sub: "google-subject-1" });
    const before = await counts();

    const answer = await api.callback(search, binding);

    expect(answer.result).toBe("external_identity_in_use");
    expect(answer.cookies).toEqual([CLEARED_BINDING]);
    expect(await counts()).toEqual(before);
    expect((await identities()).map((row) => row.user_id)).toEqual([holder.id]);
  });

  it("creates one account when two acceptances of one invitation reach the callback together", async () => {
    const { id, token } = await invite();
    const first = await startWebAcceptance(token, { sub: "google-first" });
    const second = await startWebAcceptance(token, { sub: "google-second" });
    const before = await counts();
    // A dedicated connection holds the invitation row, so both callbacks wait on it before either decides.
    const holder = await pool.connect();
    let committed = false;
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT id FROM invites WHERE id = $1 FOR UPDATE", [id]);
      const { rows } = await holder.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
      const answers = Promise.all([
        api.callback(first.search, first.binding),
        api.callback(second.search, second.binding),
      ]);
      await waitUntilBlockedBy(rows[0]?.pid ?? -1, 2);
      await holder.query("COMMIT");
      committed = true;

      const results = (await answers).map((answer) => answer.result).sort();

      expect(results).toEqual(["external_sign_in_failed", "invitationAccepted"]);
      expect(await counts()).toEqual({
        tenants: before.tenants + 1,
        users: before.users + 1,
        identities: before.identities + 1,
        acceptedInvites: before.acceptedInvites + 1,
      });
    } finally {
      if (!committed) await holder.query("ROLLBACK");
      holder.release();
    }
  });
});

const REAUTHENTICATE_BODY = { provider: "google", purpose: "reauthenticate", platform: "web" };

describe("external sign-in: re-authenticating with a linked identity", () => {
  let server: Listening;
  const api = createApi(() => server.base);

  beforeEach(async () => {
    await resetDatabase(pool);
    server = await listen(listenerWith(pool));
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await server.close();
  });

  const now = () => Math.floor(Date.now() / 1000);

  /** A user with `subject` linked, and the web session that will re-authenticate. */
  async function linkedUser(
    email: string,
    subject: string,
  ): Promise<{ user: UserRow; cookie: string; sessionId: string }> {
    const user = await makeUser(email);
    const session = await api.webSession(email);
    op.setNextIdToken({ sub: subject });
    expect((await api.link(session.cookie)).result).toBe("linked");
    return { user, ...session };
  }

  async function startReauthentication(cookie: string): Promise<{ authorizeUrl: string; binding: string }> {
    const res = await api.start({ Cookie: cookie }, REAUTHENTICATE_BODY);
    expect(res.status).toBe(200);
    return {
      authorizeUrl: startBody.parse(await res.json()).authorizeUrl,
      binding: cookieValue(res, EXTERNAL_SIGN_IN_COOKIE_NAME),
    };
  }

  /** Starts a re-authentication for the session, lets the provider answer, and presents its redirect. */
  async function reauthenticate(cookie: string): Promise<CallbackAnswer> {
    const started = await startReauthentication(cookie);
    const redirected = await op.authorize(started.authorizeUrl);
    return api.callback(redirected.search, started.binding);
  }

  /** The ids of the sessions marked re-authenticated. */
  async function markedSessions(): Promise<string[]> {
    const { rows } = await pool.query<{ id: string }>(
      "SELECT id FROM sessions WHERE reauthenticated_at IS NOT NULL ORDER BY id",
    );
    return rows.map((row) => row.id);
  }

  async function expectFailedAndUnmarked(answer: CallbackAnswer): Promise<void> {
    expect(answer.status).toBe(303);
    expect(answer.location?.href).toBe(`${APP_BASE_URL}/?page=external-sign-in&result=external_sign_in_failed`);
    expect(answer.cookies).toEqual([CLEARED_BINDING]);
    expect(await markedSessions()).toEqual([]);
  }

  describe(`POST ${START_PATH}`, () => {
    it("asks the provider for a fresh sign-in of at most five minutes and stores the calling user and session", async () => {
      const { user, cookie, sessionId } = await linkedUser("person@example.com", "google-subject-1");

      const { authorizeUrl } = await startReauthentication(cookie);

      const url = new URL(authorizeUrl);
      expect(url.searchParams.get("prompt")).toBe("login");
      expect(url.searchParams.get("max_age")).toBe("300");
      const { rows } = await pool.query<{ purpose: string; user_id: string | null; session_id: string | null }>(
        "SELECT purpose, user_id, session_id FROM external_sign_in_states WHERE used_at IS NULL",
      );
      expect(rows).toEqual([{ purpose: "reauthenticate", user_id: user.id, session_id: sessionId }]);
    });

    it("answers 401 for a re-authentication without a session and writes no state", async () => {
      const res = await api.start({}, REAUTHENTICATE_BODY);

      expect(res.status).toBe(401);
      expect(await stateCount()).toBe(0);
    });

    it("answers 401 for a web re-authentication with a native session", async () => {
      await makeUser("person@example.com");
      const { token } = tokenBody.parse(await (await api.login("person@example.com", "ios")).json());

      const res = await api.start({ Authorization: `Bearer ${token}` }, REAUTHENTICATE_BODY);

      expect(res.status).toBe(401);
      expect(await stateCount()).toBe(0);
    });
  });

  describe(`GET ${CALLBACK_PATH}`, () => {
    it("marks the calling session and no other, marks the identity used and redirects with reauthenticated", async () => {
      const { cookie, sessionId } = await linkedUser("person@example.com", "google-subject-1");
      const other = await api.webSession("person@example.com");
      op.setNextIdToken({ sub: "google-subject-1", authTime: now() - 60 });

      const answer = await reauthenticate(cookie);

      expect(answer.status).toBe(303);
      expect(answer.location?.href).toBe(`${APP_BASE_URL}/?page=external-sign-in&result=reauthenticated`);
      expect(answer.cookies).toEqual([CLEARED_BINDING]);
      expect(answer.referrerPolicy).toBe("no-referrer");
      expect(await markedSessions()).toEqual([sessionId]);
      expect(await markedSessions()).not.toContain(other.sessionId);
      const { rows } = await pool.query<{ used: boolean }>(
        "SELECT last_used_at IS NOT NULL AS used FROM user_external_identities",
      );
      expect(rows).toEqual([{ used: true }]);
    });

    it("refuses an identity linked to another account", async () => {
      const { cookie } = await linkedUser("person@example.com", "google-subject-1");
      await linkedUser("other@example.com", "google-subject-2");
      op.setNextIdToken({ sub: "google-subject-2", authTime: now() });

      await expectFailedAndUnmarked(await reauthenticate(cookie));
    });

    it("refuses an identity linked to nobody", async () => {
      const { cookie } = await linkedUser("person@example.com", "google-subject-1");
      op.setNextIdToken({ sub: "google-subject-unknown", authTime: now() });

      await expectFailedAndUnmarked(await reauthenticate(cookie));
    });

    it.each([
      ["older than five minutes", { authTime: Math.floor(Date.now() / 1000) - 600 }],
      ["missing", {}],
    ])("refuses a token whose auth_time is %s", async (_name, overrides) => {
      const { cookie } = await linkedUser("person@example.com", "google-subject-1");
      const tokenRequests = op.tokenRequestCount();
      op.setNextIdToken({ sub: "google-subject-1", ...overrides });

      await expectFailedAndUnmarked(await reauthenticate(cookie));
      expect(op.tokenRequestCount()).toBe(tokenRequests + 1);
    });

    it("refuses when the starting session was revoked before the callback", async () => {
      const { user, cookie, sessionId } = await linkedUser("person@example.com", "google-subject-1");
      const started = await startReauthentication(cookie);
      op.setNextIdToken({ sub: "google-subject-1", authTime: now() });
      const redirected = await op.authorize(started.authorizeUrl);
      const revoked = await runAsSystem("test", () =>
        withTransaction(pool, (client) => revokeUserSession(client, user.id, sessionId)),
      );
      expect(revoked).toBe(true);

      await expectFailedAndUnmarked(await api.callback(redirected.search, started.binding));
    });

    it("refuses when the tenant was suspended before the callback", async () => {
      const admin = await makeUser("admin@example.com", "admin");
      const { user, cookie } = await linkedUser("person@example.com", "google-subject-1");
      const started = await startReauthentication(cookie);
      op.setNextIdToken({ sub: "google-subject-1", authTime: now() });
      const redirected = await op.authorize(started.authorizeUrl);
      await runAsSystem("test", () =>
        withTransaction(pool, (client) => suspendAccount(client, { actorUserId: admin.id, targetUserId: user.id })),
      );

      await expectFailedAndUnmarked(await api.callback(redirected.search, started.binding));
    });

    it("marks nothing when the identity is unlinked between the mark and the identity's write", async () => {
      const { cookie } = await linkedUser("person@example.com", "google-subject-1");
      op.setNextIdToken({ sub: "google-subject-1", authTime: now() });
      // Raw DDL: no API can unlink inside the re-authentication's own transaction. The trigger deletes the identity
      // when a session is marked, between the identity lookup and the `last_used_at` write.
      await pool.query(`CREATE FUNCTION test_unlink_during_reauthentication() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF NEW.reauthenticated_at IS DISTINCT FROM OLD.reauthenticated_at THEN
            DELETE FROM user_external_identities WHERE user_id = NEW.user_id;
          END IF;
          RETURN NEW;
        END $$`);
      await pool.query(
        "CREATE TRIGGER test_unlink_during_reauthentication BEFORE UPDATE ON sessions FOR EACH ROW EXECUTE FUNCTION test_unlink_during_reauthentication()",
      );
      let failure: { error: unknown } | undefined;
      try {
        await expectFailedAndUnmarked(await reauthenticate(cookie));
        // The rollback also undid the trigger's delete.
        expect(await identities()).toHaveLength(1);
      } catch (error) {
        failure = { error };
      }
      try {
        await pool.query("DROP TRIGGER test_unlink_during_reauthentication ON sessions");
        await pool.query("DROP FUNCTION test_unlink_during_reauthentication()");
      } catch (error) {
        if (failure) throw new AggregateError([failure.error, error], "Test and cleanup failed", { cause: error });
        throw error;
      }
      if (failure) throw failure.error;
    });
  });
});

const methodsBody = z.object({
  password: z.boolean(),
  identities: z.array(
    z.strictObject({
      id: z.string(),
      provider: z.string(),
      emailAtProvider: z.string().nullable(),
      createdAt: z.string(),
      lastUsedAt: z.string().nullable(),
    }),
  ),
});

describe("external sign-in: sign-in methods and unlinking an identity", () => {
  let server: Listening;
  const api = createApi(() => server.base);

  /** Both providers point at the test provider, so an account can link two identities. */
  function bothProvidersRegistry(): ExternalIdentityProviderRegistry {
    const client = { clientId: CLIENT_ID, clientSecret: CLIENT_SECRET };
    return createExternalIdentityProviderRegistry({
      clients: { google: client, microsoft: client },
      issuers: { google: op.issuer, microsoft: op.issuer },
      execute: op.execute,
    });
  }

  let notices: NoticeRecorder;

  beforeEach(async () => {
    await resetDatabase(pool);
    notices = noticeRecorder();
    server = await listen(
      listenerWith(pool, {
        externalIdentityProviders: bothProvidersRegistry(),
        externalIdentityNoticeMailer: notices.mailer,
      }),
    );
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await server.close();
  });

  const now = () => Math.floor(Date.now() / 1000);

  async function linkIdentity(cookie: string, provider: "google" | "microsoft", subject: string): Promise<string> {
    const res = await api.start({ Cookie: cookie }, { ...LINK_BODY, provider });
    expect(res.status).toBe(200);
    op.setNextIdToken({ sub: subject, email: `${subject}@provider.example` });
    const redirected = await op.authorize(startBody.parse(await res.json()).authorizeUrl);
    expect((await api.callback(redirected.search, cookieValue(res, EXTERNAL_SIGN_IN_COOKIE_NAME))).result).toBe(
      "linked",
    );
    const { rows } = await pool.query<{ id: string }>("SELECT id FROM user_external_identities WHERE subject = $1", [
      subject,
    ]);
    if (!rows[0]) throw new Error(`no identity ${subject}`);
    return rows[0].id;
  }

  /** An account with a password, signed in on the web, with a Google identity. */
  async function passwordAccount(email: string, subject: string) {
    const user = await makeUser(email);
    const session = await api.webSession(email);
    return { user, ...session, identityId: await linkIdentity(session.cookie, "google", subject) };
  }

  /** An account without a password (as an invitation accepted with an identity leaves it), with two identities. */
  async function passwordlessAccount(email: string) {
    const user = await createUser(pool, { tenantId: await tenantForNextTestUser(pool), email, passwordHash: null });
    const { token, tokenHash } = generateOpaqueToken();
    const session = await createSession(pool, {
      userId: user.id,
      tokenHash,
      platform: "web",
      expiresAt: new Date(Date.now() + 86_400_000),
    });
    const cookie = `${SESSION_COOKIE_NAME}=${token}`;
    const google = await linkIdentity(cookie, "google", `google-${user.id}`);
    const microsoft = await linkIdentity(cookie, "microsoft", `microsoft-${user.id}`);
    return { user, cookie, sessionId: session.id, google, microsoft, googleSubject: `google-${user.id}` };
  }

  /** Re-authenticates the session through the provider with the identity `subject`. */
  async function reauthenticate(cookie: string, subject: string): Promise<void> {
    const res = await api.start({ Cookie: cookie }, { provider: "google", purpose: "reauthenticate", platform: "web" });
    expect(res.status).toBe(200);
    op.setNextIdToken({ sub: subject, authTime: now() });
    const redirected = await op.authorize(startBody.parse(await res.json()).authorizeUrl);
    const answer = await api.callback(redirected.search, cookieValue(res, EXTERNAL_SIGN_IN_COOKIE_NAME));
    expect(answer.result).toBe("reauthenticated");
  }

  const methods = (cookie: string) => fetch(`${server.base}/api/auth/methods`, { headers: { Cookie: cookie } });
  const unlink = (cookie: string, identityId: string) =>
    fetch(`${server.base}/api/auth/external/identities/${identityId}/unlink`, {
      method: "POST",
      headers: { Cookie: cookie },
    });

  async function identityIds(): Promise<string[]> {
    const { rows } = await pool.query<{ id: string }>("SELECT id FROM user_external_identities ORDER BY id");
    return rows.map((row) => row.id);
  }

  describe("GET /api/auth/methods", () => {
    it("answers whether the account has a password and its own identities, oldest first, and no other account's", async () => {
      const account = await passwordlessAccount("person@example.com");
      await passwordAccount("other@example.com", "other-subject");

      const res = await methods(account.cookie);

      expect(res.status).toBe(200);
      const body = methodsBody.parse(await res.json());
      expect(body.password).toBe(false);
      expect(body.identities.map((identity) => [identity.id, identity.provider, identity.emailAtProvider])).toEqual([
        [account.google, "google", `google-${account.user.id}@provider.example`],
        [account.microsoft, "microsoft", `microsoft-${account.user.id}@provider.example`],
      ]);
      expect(body.identities[0]?.lastUsedAt).toBeNull();
      expect(Date.parse(body.identities[0]?.createdAt ?? "")).not.toBeNaN();
    });

    it("answers password true for an account with a password", async () => {
      const account = await passwordAccount("person@example.com", "google-subject-1");

      const body = methodsBody.parse(await (await methods(account.cookie)).json());

      expect(body.password).toBe(true);
      expect(body.identities.map((identity) => identity.id)).toEqual([account.identityId]);
    });

    it("answers 401 without a session", async () => {
      expect((await fetch(`${server.base}/api/auth/methods`)).status).toBe(401);
    });
  });

  describe("POST /api/auth/external/identities/:id/unlink", () => {
    it("unlinks the only identity of a re-authenticated account with a password", async () => {
      const account = await passwordAccount("person@example.com", "google-subject-1");
      await reauthenticate(account.cookie, "google-subject-1");

      const res = await unlink(account.cookie, account.identityId);

      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true });
      expect(await identityIds()).toEqual([]);
      expect(methodsBody.parse(await (await methods(account.cookie)).json())).toEqual({
        password: true,
        identities: [],
      });
    });

    it("tells the account's address with one externalIdentityUnlinked notice naming the provider", async () => {
      const account = await passwordlessAccount("person@example.com");
      await reauthenticate(account.cookie, account.googleSubject);
      expect(notices.notices.map((notice) => [notice.kind, notice.provider])).toEqual([
        ["externalIdentityLinked", "google"],
        ["externalIdentityLinked", "microsoft"],
      ]);

      expect((await unlink(account.cookie, account.microsoft)).status).toBe(200);

      expect(notices.notices.slice(2)).toEqual([
        { to: "person@example.com", kind: "externalIdentityUnlinked", provider: "microsoft", locale: "cs" },
      ]);
      await vi.waitFor(() => expect(notices.sent()).toHaveLength(3));
      const unlinked = notices.sent().find((mail) => mail.subject.includes("odebráno"));
      expect(unlinked?.subject).toBe("Z vašeho účtu bylo odebráno přihlašování přes Microsoft");
      expect(unlinked?.to).toBe("person@example.com");
    });

    it("sends the unlink notice in English for an account with locale en", async () => {
      await makeUser("person@example.com", undefined, "en");
      const session = await api.webSession("person@example.com");
      const identityId = await linkIdentity(session.cookie, "google", "google-subject-1");
      await reauthenticate(session.cookie, "google-subject-1");

      expect((await unlink(session.cookie, identityId)).status).toBe(200);

      await vi.waitFor(() => expect(notices.sent()).toHaveLength(2));
      expect(notices.sent().map((mail) => mail.subject)).toEqual([
        "Sign-in with Google was added to your account",
        "Sign-in with Google was removed from your account",
      ]);
    });

    it("unlinks one of two identities of an account without a password, and refuses its last one with 409", async () => {
      const account = await passwordlessAccount("person@example.com");
      await reauthenticate(account.cookie, account.googleSubject);

      const first = await unlink(account.cookie, account.microsoft);
      expect(first.status).toBe(200);
      const last = await unlink(account.cookie, account.google);

      expect(last.status).toBe(409);
      expect(errorBody.parse(await last.json()).code).toBe("last_sign_in_method");
      expect(await identityIds()).toEqual([account.google]);
      // Two links and the one unlink; the refused unlink tells nobody.
      expect(notices.notices.map((notice) => notice.kind)).toEqual([
        "externalIdentityLinked",
        "externalIdentityLinked",
        "externalIdentityUnlinked",
      ]);
    });

    it("leaves one identity when two unlinks of an account without a password race", async () => {
      const account = await passwordlessAccount("person@example.com");
      await reauthenticate(account.cookie, account.googleSubject);
      const holder = await pool.connect();
      let answers: Response[];
      try {
        await holder.query("BEGIN");
        await holder.query("SELECT id FROM users WHERE id = $1 FOR UPDATE", [account.user.id]);
        const { rows } = await holder.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
        const racing = [unlink(account.cookie, account.google), unlink(account.cookie, account.microsoft)];
        for (const request of racing) request.catch(() => undefined);
        await waitUntilBlockedBy(rows[0]!.pid, 2);
        await holder.query("COMMIT");
        answers = await Promise.all(racing);
      } finally {
        holder.release();
      }

      expect(answers.map((answer) => answer.status).sort()).toEqual([200, 409]);
      expect(await identityIds()).toHaveLength(1);
    });

    it("answers 403 reauthentication_required without a recent re-authentication and unlinks nothing", async () => {
      const account = await passwordAccount("person@example.com", "google-subject-1");

      const res = await unlink(account.cookie, account.identityId);

      expect(res.status).toBe(403);
      expect(errorBody.parse(await res.json()).code).toBe("reauthentication_required");
      expect(await identityIds()).toEqual([account.identityId]);
      expect(notices.notices.map((notice) => notice.kind)).toEqual(["externalIdentityLinked"]);
    });

    it("answers another account's identity exactly like an unknown id, with 404, and unlinks nothing", async () => {
      const account = await passwordAccount("person@example.com", "google-subject-1");
      const other = await passwordAccount("other@example.com", "google-subject-2");
      await reauthenticate(account.cookie, "google-subject-1");

      const foreign = await unlink(account.cookie, other.identityId);
      const unknown = await unlink(account.cookie, randomUUID());

      expect(foreign.status).toBe(404);
      expect(errorBody.parse(await foreign.json())).toEqual(errorBody.parse(await unknown.json()));
      expect((await identityIds()).sort()).toEqual([account.identityId, other.identityId].sort());
    });

    it("answers 400 for an id that is not a UUID", async () => {
      const account = await passwordAccount("person@example.com", "google-subject-1");

      const res = await unlink(account.cookie, "not-a-uuid");

      expect(res.status).toBe(400);
      expect(errorBody.parse(await res.json()).code).toBe("validation_failed");
    });

    it("answers 401 without a session", async () => {
      expect((await unlink("", randomUUID())).status).toBe(401);
    });

    it("deletes the identity's unredeemed handoff with it, which then redeems nothing", async () => {
      const account = await passwordAccount("person@example.com", "google-subject-1");
      const { verifier, challenge } = newVerifier();
      const started = await api.start(
        {},
        { provider: "google", purpose: "signIn", platform: "ios", handoffChallenge: challenge },
      );
      op.setNextIdToken({ sub: "google-subject-1" });
      const redirected = await op.authorize(startBody.parse(await started.json()).authorizeUrl);
      const handedOff = await fetch(`${server.base}${CALLBACK_PATH}${redirected.search}`, { redirect: "manual" });
      const code = new URL(handedOff.headers.get("location") ?? "").searchParams.get("handoff");
      if (!code) throw new Error("expected a handoff code");
      await reauthenticate(account.cookie, "google-subject-1");

      expect((await unlink(account.cookie, account.identityId)).status).toBe(200);

      const { rows } = await pool.query<{ n: number }>("SELECT count(*)::int AS n FROM external_sign_in_handoffs");
      expect(rows[0]?.n).toBe(0);
      const exchange = await fetch(`${server.base}/api/auth/external/handoff`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ handoff: code, handoffVerifier: verifier, platform: "ios" }),
      });
      expect(exchange.status).toBe(401);
    });

    it("lets an unlink holding the user row delete a handoff whose exchange waits for that row", async () => {
      const account = await passwordAccount("person@example.com", "google-subject-1");
      const { verifier, challenge } = newVerifier();
      const started = await api.start(
        {},
        { provider: "google", purpose: "signIn", platform: "ios", handoffChallenge: challenge },
      );
      op.setNextIdToken({ sub: "google-subject-1" });
      const redirected = await op.authorize(startBody.parse(await started.json()).authorizeUrl);
      const handedOff = await fetch(`${server.base}${CALLBACK_PATH}${redirected.search}`, { redirect: "manual" });
      const code = new URL(handedOff.headers.get("location") ?? "").searchParams.get("handoff");
      if (!code) throw new Error("expected a handoff code");
      const sessionsBefore = (await sessionRows()).length;
      // Holds the user row as an unlink does, then deletes as it does; a handoff the waiting exchange had locked
      // would make the delete wait, which the lock timeout turns into a failure.
      const holder = await pool.connect();
      let exchange: Response;
      try {
        await holder.query("BEGIN");
        await holder.query("SET LOCAL lock_timeout = '2s'");
        await holder.query("SELECT id FROM users WHERE id = $1 FOR UPDATE", [account.user.id]);
        const { rows } = await holder.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
        const exchanging = fetch(`${server.base}/api/auth/external/handoff`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ handoff: code, handoffVerifier: verifier, platform: "ios" }),
        });
        exchanging.catch(() => undefined);
        await waitUntilBlockedBy(rows[0]!.pid);
        await holder.query("DELETE FROM external_sign_in_handoffs WHERE identity_id = $1", [account.identityId]);
        await holder.query("DELETE FROM user_external_identities WHERE id = $1", [account.identityId]);
        await holder.query("COMMIT");
        exchange = await exchanging;
      } finally {
        holder.release();
      }

      expect(exchange.status).toBe(401);
      expect((await sessionRows()).length).toBe(sessionsBefore);
    });
  });

  describe("unlinkExternalIdentity", () => {
    it("refuses an account whose tenant is no longer active with UnauthorizedError and unlinks nothing", async () => {
      const admin = await makeUser("admin@example.com", "admin");
      const account = await passwordAccount("person@example.com", "google-subject-1");
      await reauthenticate(account.cookie, "google-subject-1");
      await runAsSystem("test", () =>
        withTransaction(pool, (client) =>
          suspendAccount(client, { actorUserId: admin.id, targetUserId: account.user.id }),
        ),
      );

      await expect(
        runAsSystem("test", () =>
          unlinkExternalIdentity(pool, silentNoticeMailer, {
            userId: account.user.id,
            sessionId: account.sessionId,
            identityId: account.identityId,
          }),
        ),
      ).rejects.toBeInstanceOf(UnauthorizedError);
      expect(await identityIds()).toEqual([account.identityId]);
    });

    it("answers NotFoundError for an unknown user", async () => {
      await expect(
        runAsSystem("test", () =>
          unlinkExternalIdentity(pool, silentNoticeMailer, {
            userId: randomUUID(),
            sessionId: randomUUID(),
            identityId: randomUUID(),
          }),
        ),
      ).rejects.toBeInstanceOf(NotFoundError);
    });
  });
});

const APPLE_SERVICES_ID = "com.example.alldots.web";
const APPLE_FORM_POST_PATH = "/api/auth/external/callback/apple";
const APPLE_ORIGIN = "https://appleid.apple.com";

describe("external sign-in: Sign in with Apple in the browser", () => {
  let server: Listening;
  let apple: TestOidcProvider;
  // Provisioning an invited account refuses a pool that bypasses row-level security.
  let dataPool: Pool;
  let admin: UserRow;
  const api = createApi(() => server.base);

  beforeAll(async () => {
    dataPool = await createRuntimeRolePool(pool, "alldots_data");
    // The signed client secret itself is verified in externalSignInActions.test.ts; here any JWT-shaped secret passes.
    apple = await startTestOidcProvider({
      clientId: APPLE_SERVICES_ID,
      clientSecret: async (secret) => secret.split(".").length === 3,
      authorizationResponseIss: false,
    });
  });

  afterAll(async () => {
    try {
      await apple.stop();
    } finally {
      await dataPool.end();
    }
  });

  function appleRegistry(): ExternalIdentityProviderRegistry {
    return createExternalIdentityProviderRegistry({
      clients: {
        google: { clientId: CLIENT_ID, clientSecret: CLIENT_SECRET },
        apple: {
          teamId: "TEAM123456",
          keyId: "KEY1234567",
          servicesId: APPLE_SERVICES_ID,
          bundleId: null,
          privateKey: generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey,
        },
      },
      issuers: { google: op.issuer, apple: apple.issuer },
      execute: apple.execute,
    });
  }

  beforeEach(async () => {
    await resetDatabase(pool);
    server = await listen(listenerWith(dataPool, { externalIdentityProviders: appleRegistry() }));
    admin = await makeUser("admin@example.com", "admin");
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await server.close();
  });

  const formPost = (body: string, headers: Record<string, string> = {}) =>
    fetch(`${server.base}${APPLE_FORM_POST_PATH}`, {
      method: "POST",
      redirect: "manual",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Origin: APPLE_ORIGIN, ...headers },
      body,
    });

  interface AppleStart {
    binding: string;
    /** The form Apple would post: the provider's answer to the authorization request. */
    form: URLSearchParams;
  }

  async function startApple(headers: Record<string, string>, body: Record<string, unknown>): Promise<AppleStart> {
    const res = await api.start(headers, { provider: "apple", platform: "web", ...body });
    expect(res.status).toBe(200);
    const redirected = await apple.authorize(startBody.parse(await res.json()).authorizeUrl);
    expect(`${redirected.origin}${redirected.pathname}`).toBe(`${APP_BASE_URL}${APPLE_FORM_POST_PATH}`);
    return { binding: cookieValue(res, EXTERNAL_SIGN_IN_COOKIE_NAME), form: new URLSearchParams(redirected.search) };
  }

  /** Posts the form like Apple, then follows the 303 like the browser, with the binding cookie. */
  async function finish(started: AppleStart, user?: unknown): Promise<CallbackAnswer> {
    const form = new URLSearchParams(started.form);
    if (user !== undefined) form.set("user", JSON.stringify(user));
    const posted = await formPost(form.toString());
    expect(posted.status).toBe(303);
    const location = new URL(posted.headers.get("location") ?? "");
    expect(`${location.origin}${location.pathname}`).toBe(`${APP_BASE_URL}${CALLBACK_PATH}`);
    return api.callback(location.search, started.binding);
  }

  async function providerNames(): Promise<Array<string | null>> {
    const { rows } = await pool.query<{ provider_name: string | null }>(
      "SELECT provider_name FROM external_sign_in_states ORDER BY created_at",
    );
    return rows.map((row) => row.provider_name);
  }

  async function invite(): Promise<string> {
    const created = await runAsSystem("test", () =>
      withTransaction(pool, (client) =>
        createInvite(client, { email: INVITEE, invitedBy: admin.id, appBaseUrl: APP_BASE_URL, mailer: null }),
      ),
    );
    const token = new URLSearchParams(new URL(created.inviteUrl).hash.slice(1)).get("token");
    if (!token) throw new Error("expected an invitation token");
    return token;
  }

  async function inviteeName(): Promise<string | null | undefined> {
    const { rows } = await pool.query<{ display_name: string | null }>(
      "SELECT display_name FROM users WHERE email = $1",
      [INVITEE],
    );
    return rows[0]?.display_name;
  }

  describe(`POST ${START_PATH}`, () => {
    it("asks Apple for openid name email with a form post to its own callback and no prompt", async () => {
      await makeUser("person@example.com");
      const { cookie } = await api.webSession("person@example.com");

      const res = await api.start({ Cookie: cookie }, { ...LINK_BODY, provider: "apple" });

      expect(res.status).toBe(200);
      const url = new URL(startBody.parse(await res.json()).authorizeUrl);
      expect(url.searchParams.get("client_id")).toBe(APPLE_SERVICES_ID);
      expect(url.searchParams.get("scope")).toBe("openid name email");
      expect(url.searchParams.get("response_mode")).toBe("form_post");
      expect(url.searchParams.get("redirect_uri")).toBe(`${APP_BASE_URL}${APPLE_FORM_POST_PATH}`);
      expect(url.searchParams.has("prompt")).toBe(false);
      expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    });

    it("refuses a re-authentication with Apple with 400 validation_failed on provider and writes no state", async () => {
      await makeUser("person@example.com");
      const { cookie } = await api.webSession("person@example.com");

      const res = await api.start(
        { Cookie: cookie },
        { provider: "apple", purpose: "reauthenticate", platform: "web" },
      );

      expect(res.status).toBe(400);
      expect(z.object({ code: z.string(), details: z.object({ field: z.string() }) }).parse(await res.json())).toEqual({
        code: "validation_failed",
        details: { field: "provider" },
      });
      expect(await stateCount()).toBe(0);
    });
  });

  describe(`POST ${APPLE_FORM_POST_PATH}`, () => {
    it("answers a 303 to the shared callback with the same state and code, which links the identity", async () => {
      const user = await makeUser("person@example.com");
      const { cookie } = await api.webSession("person@example.com");
      apple.setNextIdToken({ sub: "apple-subject-1", email: "relay@privaterelay.appleid.example" });
      const started = await startApple({ Cookie: cookie }, { purpose: "link" });

      const posted = await formPost(started.form.toString());

      expect(posted.status).toBe(303);
      expect(posted.headers.get("set-cookie")).toBeNull();
      expect(posted.headers.get("referrer-policy")).toBe("no-referrer");
      expect(posted.headers.get("cache-control")).toBe("no-store");
      const location = new URL(posted.headers.get("location") ?? "");
      expect(`${location.origin}${location.pathname}`).toBe(`${APP_BASE_URL}${CALLBACK_PATH}`);
      expect([...location.searchParams.keys()].sort()).toEqual(["code", "state"]);
      expect(location.searchParams.get("state")).toBe(started.form.get("state"));
      expect(location.searchParams.get("code")).toBe(started.form.get("code"));

      const answer = await api.callback(location.search, started.binding);

      expect(answer.result).toBe("linked");
      expect(await identities()).toEqual([
        {
          user_id: user.id,
          provider: "apple",
          issuer: apple.issuer.href,
          subject: "apple-subject-1",
          email_at_provider: "relay@privaterelay.appleid.example",
        },
      ]);
    });

    it("signs in to the web with a linked Apple identity", async () => {
      await makeUser("person@example.com");
      const { cookie } = await api.webSession("person@example.com");
      apple.setNextIdToken({ sub: "apple-subject-1" });
      expect((await finish(await startApple({ Cookie: cookie }, { purpose: "link" }))).result).toBe("linked");

      apple.setNextIdToken({ sub: "apple-subject-1" });
      const answer = await finish(await startApple({}, { purpose: "signIn" }));

      expect(answer.result).toBe("signedIn");
      expect(answer.cookies[1]).toMatch(new RegExp(`^${SESSION_COOKIE_NAME}=[^;]+; Path=/; HttpOnly; Secure`));
    });

    it("forwards Apple's error, which ends the sign-in as cancelled", async () => {
      await makeUser("person@example.com");
      const { cookie } = await api.webSession("person@example.com");
      const started = await startApple({ Cookie: cookie }, { purpose: "link" });
      const form = new URLSearchParams({ state: started.form.get("state") ?? "", error: "user_cancelled_authorize" });

      const posted = await formPost(form.toString());

      expect(posted.status).toBe(303);
      const location = new URL(posted.headers.get("location") ?? "");
      expect(location.searchParams.get("error")).toBe("user_cancelled_authorize");
      expect(location.searchParams.has("code")).toBe(false);
      expect((await api.callback(location.search, started.binding)).result).toBe("external_sign_in_cancelled");
      expect(await identities()).toEqual([]);
    });

    describe("accepting an invitation", () => {
      it("names the account with the first authorization's name when the invitee chose none", async () => {
        apple.setNextIdToken({ sub: "apple-invitee" });
        const started = await startApple({}, { purpose: "acceptInvitation", invitationToken: await invite() });

        const answer = await finish(started, { name: { firstName: "Jane", lastName: "Appleseed" }, email: INVITEE });

        expect(answer.result).toBe("invitationAccepted");
        expect(await inviteeName()).toBe("Jane Appleseed");
        expect((await identities()).map((row) => row.provider)).toEqual(["apple"]);
        // Kept once the new tenant is provisioned, under its own data key.
        expect(await refreshTokenClients()).toEqual([
          { provider: "apple", client_id: APPLE_SERVICES_ID, sealed: true },
        ]);
        const { rows } = await pool.query<{ status: string; keys: number }>(
          `SELECT t.status, (SELECT count(*)::int FROM tenant_keys k WHERE k.tenant_id = t.id) AS keys
             FROM tenants t JOIN users u ON u.tenant_id = t.id WHERE u.email = $1`,
          [INVITEE],
        );
        expect(rows).toEqual([{ status: "active", keys: 1 }]);
      });

      it("keeps the name the invitee chose over Apple's", async () => {
        const started = await startApple(
          {},
          { purpose: "acceptInvitation", invitationToken: await invite(), displayName: "Nova" },
        );

        const answer = await finish(started, { name: { firstName: "Jane", lastName: "Appleseed" } });

        expect(answer.result).toBe("invitationAccepted");
        expect(await inviteeName()).toBe("Nova");
      });

      it("uses a lone first name, and no name without a user field", async () => {
        const first = await startApple({}, { purpose: "acceptInvitation", invitationToken: await invite() });
        apple.setNextIdToken({ sub: "apple-invitee" });
        expect((await finish(first, { name: { firstName: " Jane " } })).result).toBe("invitationAccepted");
        expect(await inviteeName()).toBe("Jane");

        await resetDatabase(pool);
        admin = await makeUser("admin@example.com", "admin");
        const second = await startApple({}, { purpose: "acceptInvitation", invitationToken: await invite() });
        expect((await finish(second)).result).toBe("invitationAccepted");
        expect(await inviteeName()).toBeNull();
      });

      it("drops a name that is no usable display name and still accepts", async () => {
        const started = await startApple({}, { purpose: "acceptInvitation", invitationToken: await invite() });

        const answer = await finish(started, { name: { firstName: "x".repeat(81) } });

        expect(answer.result).toBe("invitationAccepted");
        expect(await inviteeName()).toBeNull();
      });
    });

    describe("stores the posted name only on an open Apple state", () => {
      const user = JSON.stringify({ name: { firstName: "Jane", lastName: "Appleseed" } });

      it("stores it on the open state the form names", async () => {
        const started = await startApple({}, { purpose: "acceptInvitation", invitationToken: await invite() });
        const form = new URLSearchParams(started.form);
        form.set("user", user);

        expect((await formPost(form.toString())).status).toBe(303);

        expect(await providerNames()).toEqual(["Jane Appleseed"]);
      });

      it("stores it nowhere for an unknown state, and still redirects", async () => {
        await startApple({}, { purpose: "acceptInvitation", invitationToken: await invite() });
        const form = new URLSearchParams({ state: randomBytes(32).toString("base64url"), code: "some-code", user });

        expect((await formPost(form.toString())).status).toBe(303);

        expect(await providerNames()).toEqual([null]);
      });

      it("stores it nowhere for a used state", async () => {
        const started = await startApple({}, { purpose: "acceptInvitation", invitationToken: await invite() });
        expect((await finish(started)).result).toBe("invitationAccepted");
        const form = new URLSearchParams(started.form);
        form.set("user", user);

        expect((await formPost(form.toString())).status).toBe(303);

        expect(await providerNames()).toEqual([null]);
      });

      it("stores it nowhere for an expired state", async () => {
        const started = await startApple({}, { purpose: "acceptInvitation", invitationToken: await invite() });
        // Production writes states valid for ten minutes; ageing the row stands in for waiting them out.
        await pool.query("UPDATE external_sign_in_states SET expires_at = now() - interval '1 second'");
        const form = new URLSearchParams(started.form);
        form.set("user", user);

        expect((await formPost(form.toString())).status).toBe(303);

        expect(await providerNames()).toEqual([null]);
      });

      it("stores it nowhere for another provider's state", async () => {
        const res = await api.start({}, { provider: "google", purpose: "signIn", platform: "web" });
        const redirected = await op.authorize(startBody.parse(await res.json()).authorizeUrl);
        const form = new URLSearchParams({
          state: redirected.searchParams.get("state") ?? "",
          code: redirected.searchParams.get("code") ?? "",
          user,
        });

        expect((await formPost(form.toString())).status).toBe(303);

        expect(await providerNames()).toEqual([null]);
      });
    });

    it("answers 413 for a form over 16 KiB and stores nothing", async () => {
      const started = await startApple({}, { purpose: "acceptInvitation", invitationToken: await invite() });
      const form = new URLSearchParams(started.form);
      form.set("user", JSON.stringify({ name: { firstName: "Jane" }, padding: "x".repeat(16 * 1024) }));

      const res = await formPost(form.toString());

      expect(res.status).toBe(413);
      expect(await providerNames()).toEqual([null]);
    });

    it.each([
      ["a JSON body", (form: URLSearchParams) => JSON.stringify(Object.fromEntries(form)), "application/json"],
      ["no state", (form: URLSearchParams) => (form.delete("state"), form.toString()), undefined],
      ["an empty state", (form: URLSearchParams) => (form.set("state", ""), form.toString()), undefined],
      ["a repeated state", (form: URLSearchParams) => (form.append("state", "other"), form.toString()), undefined],
      ["neither code nor error", (form: URLSearchParams) => (form.delete("code"), form.toString()), undefined],
      ["both code and error", (form: URLSearchParams) => (form.set("error", "x"), form.toString()), undefined],
      ["a user that is not JSON", (form: URLSearchParams) => (form.set("user", "{"), form.toString()), undefined],
      ["a user that is no object", (form: URLSearchParams) => (form.set("user", "[]"), form.toString()), undefined],
      [
        "a name that is no object",
        (form: URLSearchParams) => (form.set("user", '{"name":"Jane"}'), form.toString()),
        undefined,
      ],
      [
        "a first name that is no string",
        (form: URLSearchParams) => (form.set("user", '{"name":{"firstName":7}}'), form.toString()),
        undefined,
      ],
    ])("answers 400 validation_failed for %s and stores nothing", async (_name, build, contentType) => {
      const started = await startApple({}, { purpose: "acceptInvitation", invitationToken: await invite() });
      const form = new URLSearchParams(started.form);
      form.set("user", JSON.stringify({ name: { firstName: "Jane" } }));

      const res = await formPost(build(form), contentType ? { "Content-Type": contentType } : {});

      expect(res.status).toBe(400);
      expect(errorBody.parse(await res.json()).code).toBe("validation_failed");
      expect(await providerNames()).toEqual([null]);
    });
  });
});

const APPLE_BUNDLE_ID = "com.example.alldots";
const APPLE_NATIVE_PATH = "/api/auth/external/apple/native";
const nativeStartBody = z.object({ state: z.string(), nonce: z.string() }).strict();
const nativeErrorBody = z.object({ error: z.object({ code: z.string() }) });
const clientSecretClaims = z.object({ iss: z.string(), sub: z.string(), aud: z.string() });

describe("external sign-in: Sign in with Apple in an app", () => {
  let server: Listening;
  let apple: TestOidcProvider;
  // Provisioning an invited account refuses a pool that bypasses row-level security.
  let dataPool: Pool;
  let admin: UserRow;
  const api = createApi(() => server.base);
  const now = () => Math.floor(Date.now() / 1000);

  beforeAll(async () => {
    dataPool = await createRuntimeRolePool(pool, "alldots_data");
    // The signed client secret itself is verified in externalSignInActions.test.ts; here any JWT-shaped secret passes,
    // and the native code is redeemed only by the bundle id.
    apple = await startTestOidcProvider({
      clientId: APPLE_SERVICES_ID,
      nativeClientId: APPLE_BUNDLE_ID,
      clientSecret: async (secret) => secret.split(".").length === 3,
      authorizationResponseIss: false,
    });
  });

  afterAll(async () => {
    try {
      await apple.stop();
    } finally {
      await dataPool.end();
    }
  });

  function appleRegistry(options: { bundleId?: string | null; issuer?: URL } = {}): ExternalIdentityProviderRegistry {
    return createExternalIdentityProviderRegistry({
      clients: {
        google: { clientId: CLIENT_ID, clientSecret: CLIENT_SECRET },
        apple: {
          teamId: "TEAM123456",
          keyId: "KEY1234567",
          servicesId: APPLE_SERVICES_ID,
          bundleId: options.bundleId === undefined ? APPLE_BUNDLE_ID : options.bundleId,
          privateKey: generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey,
        },
      },
      issuers: { google: op.issuer, apple: options.issuer ?? apple.issuer },
      execute: apple.execute,
    });
  }

  beforeEach(async () => {
    await resetDatabase(pool);
    server = await listen(listenerWith(dataPool, { externalIdentityProviders: appleRegistry() }));
    admin = await makeUser("admin@example.com", "admin");
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await server.close();
  });

  interface NativeStart {
    state: string;
    nonce: string;
    verifier: string;
  }

  async function nativeStart(
    headers: Record<string, string>,
    body: Record<string, unknown>,
    platform: "ios" | "macos" = "ios",
  ): Promise<NativeStart> {
    const { verifier, challenge } = newVerifier();
    const res = await api.start(headers, {
      provider: "apple",
      platform,
      flow: "native",
      handoffChallenge: challenge,
      ...body,
    });
    expect(res.status).toBe(200);
    return { ...nativeStartBody.parse(await res.json()), verifier };
  }

  const complete = (body: Record<string, unknown>, base = server.base) =>
    fetch(`${base}${APPLE_NATIVE_PATH}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

  interface FinishOptions {
    identityToken?: TestIdTokenOverrides;
    codeIdToken?: TestIdTokenOverrides;
    /** Replaces or adds request body fields. */
    body?: Record<string, unknown>;
    base?: string;
  }

  /** Lets the app's sheet answer for the started state, then completes it as the app does. */
  async function finish(started: NativeStart, options: FinishOptions = {}): Promise<Response> {
    const answer = await apple.issueNativeAnswer({
      nonce: started.nonce,
      ...(options.identityToken ? { identityToken: options.identityToken } : {}),
      ...(options.codeIdToken ? { codeIdToken: options.codeIdToken } : {}),
    });
    return complete(
      {
        state: started.state,
        handoffVerifier: started.verifier,
        platform: "ios",
        ...answer,
        ...IPHONE,
        ...options.body,
      },
      options.base,
    );
  }

  async function expectRefused(res: Response, code = "external_sign_in_failed"): Promise<void> {
    expect(res.status).toBe(400);
    expect(nativeErrorBody.parse(await res.json())).toEqual({ error: { code } });
  }

  async function bearerOf(email: string): Promise<{ token: string; sessionId: string }> {
    const { token } = tokenBody.parse(await (await api.login(email, "ios")).json());
    const current = await fetch(`${server.base}/api/auth/session`, { headers: { Authorization: `Bearer ${token}` } });
    return { token, sessionId: sessionBody.parse(await current.json()).session.id };
  }

  /** A user with the Apple identity `subject` linked through the native flow, and the iOS session that linked it. */
  async function linkedAppleUser(
    email: string,
    subject: string,
  ): Promise<{ user: UserRow; token: string; sessionId: string }> {
    const user = await makeUser(email);
    const session = await bearerOf(email);
    const started = await nativeStart({ Authorization: `Bearer ${session.token}` }, { purpose: "link" });
    const res = await finish(started, { identityToken: { sub: subject } });
    expect(res.status).toBe(200);
    return { user, ...session };
  }

  async function invite(): Promise<string> {
    const created = await runAsSystem("test", () =>
      withTransaction(pool, (client) =>
        createInvite(client, { email: INVITEE, invitedBy: admin.id, appBaseUrl: APP_BASE_URL, mailer: null }),
      ),
    );
    const token = new URLSearchParams(new URL(created.inviteUrl).hash.slice(1)).get("token");
    if (!token) throw new Error("expected an invitation token");
    return token;
  }

  async function inviteeName(): Promise<string | null | undefined> {
    const { rows } = await pool.query<{ display_name: string | null }>(
      "SELECT display_name FROM users WHERE email = $1",
      [INVITEE],
    );
    return rows[0]?.display_name;
  }

  async function statesUsed(): Promise<boolean[]> {
    const { rows } = await pool.query<{ used: boolean }>(
      "SELECT used_at IS NOT NULL AS used FROM external_sign_in_states ORDER BY created_at",
    );
    return rows.map((row) => row.used);
  }

  async function markedSessions(): Promise<string[]> {
    const { rows } = await pool.query<{ id: string }>(
      "SELECT id FROM sessions WHERE reauthenticated_at IS NOT NULL ORDER BY id",
    );
    return rows.map((row) => row.id);
  }

  async function expectSignedInOnIos(res: Response, user: { id: string; email: string }): Promise<void> {
    expect(res.status).toBe(200);
    expect(res.headers.get("set-cookie")).toBeNull();
    const body = exchangeBody.parse(await res.json());
    expect(body.user).toEqual({ id: user.id, email: user.email, role: "member" });
    const current = await fetch(`${server.base}/api/auth/session`, {
      headers: { Authorization: `Bearer ${body.token}` },
    });
    expect(
      z
        .object({ user: z.object({ id: z.string() }), session: z.object({ platform: z.string() }) })
        .parse(await current.json()),
    ).toEqual({ user: { id: user.id }, session: { platform: "ios" } });
  }

  describe(`POST ${START_PATH} with flow native`, () => {
    it("answers only the state and the nonce, sets no cookie and stores an Apple state bound to the app's challenge", async () => {
      const { verifier, challenge } = newVerifier();

      const res = await api.start(
        {},
        { provider: "apple", purpose: "signIn", platform: "macos", flow: "native", handoffChallenge: challenge },
      );

      expect(res.status).toBe(200);
      expect(res.headers.get("set-cookie")).toBeNull();
      const body = nativeStartBody.parse(await res.json());
      expect(body.state).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(body.nonce).toMatch(/^[A-Za-z0-9_-]{43}$/);
      const { rows } = await pool.query<{
        purpose: string;
        provider: string;
        platform: string;
        nonce: string;
        handoff_challenge: string | null;
        browser_binding_hash: string | null;
      }>(
        "SELECT purpose, provider, platform, nonce, handoff_challenge, browser_binding_hash FROM external_sign_in_states",
      );
      expect(rows).toEqual([
        {
          purpose: "signIn",
          provider: "apple",
          platform: "macos",
          nonce: body.nonce,
          handoff_challenge: challenge,
          browser_binding_hash: null,
        },
      ]);
      expect(verifier).not.toBe(challenge);
    });

    it("starts every purpose: an invitation without a session, a link and a re-authentication with the app's session", async () => {
      const user = await makeUser("person@example.com");
      const { token, sessionId } = await bearerOf("person@example.com");

      await nativeStart({}, { purpose: "acceptInvitation", invitationToken: await invite() });
      await nativeStart({ Authorization: `Bearer ${token}` }, { purpose: "link" });
      await nativeStart({ Authorization: `Bearer ${token}` }, { purpose: "reauthenticate" });

      const { rows } = await pool.query<{ purpose: string; user_id: string | null; session_id: string | null }>(
        "SELECT purpose, user_id, session_id FROM external_sign_in_states ORDER BY created_at",
      );
      expect(rows).toEqual([
        { purpose: "acceptInvitation", user_id: null, session_id: null },
        { purpose: "link", user_id: user.id, session_id: sessionId },
        { purpose: "reauthenticate", user_id: user.id, session_id: sessionId },
      ]);
    });

    it.each([
      ["a non-Apple provider", { provider: "google" }, "provider"],
      ["the web platform", { platform: "web", handoffChallenge: undefined }, "platform"],
      ["the android platform", { platform: "android" }, "platform"],
      ["an unknown flow", { flow: "redirect" }, "flow"],
    ])("answers 400 validation_failed for %s and writes no state", async (_name, override, field) => {
      const res = await api.start(
        {},
        {
          provider: "apple",
          purpose: "signIn",
          platform: "ios",
          flow: "native",
          handoffChallenge: newVerifier().challenge,
          ...override,
        },
      );

      expect(res.status).toBe(400);
      expect(z.object({ code: z.string(), details: z.object({ field: z.string() }) }).parse(await res.json())).toEqual({
        code: "validation_failed",
        details: { field },
      });
      expect(await stateCount()).toBe(0);
    });

    it("answers 400 external_provider_unavailable without a bundle id and writes no state", async () => {
      const withoutBundle = await listen(
        listenerWith(dataPool, { externalIdentityProviders: appleRegistry({ bundleId: null }) }),
      );
      try {
        const res = await fetch(`${withoutBundle.base}${START_PATH}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            provider: "apple",
            purpose: "signIn",
            platform: "ios",
            flow: "native",
            handoffChallenge: newVerifier().challenge,
          }),
        });

        expect(res.status).toBe(400);
        expect(errorBody.parse(await res.json()).code).toBe("external_provider_unavailable");
        expect(await stateCount()).toBe(0);
      } finally {
        await withoutBundle.close();
      }
    });
  });

  describe(`POST ${APPLE_NATIVE_PATH}`, () => {
    it("signs in with a linked Apple identity: a new iOS session's token and the user, no cookie", async () => {
      const { user } = await linkedAppleUser("person@example.com", "apple-subject-1");
      const sessions = await sessionRows();
      const started = await nativeStart({}, { purpose: "signIn" });

      const res = await finish(started, { identityToken: { sub: "apple-subject-1" } });

      await expectSignedInOnIos(res, user);
      expect((await sessionRows()).slice(sessions.length)).toEqual([
        { user_id: user.id, platform: "ios", device_kind: "iphone", device_name: IPHONE.deviceName },
      ]);
      expect(await statesUsed()).toEqual([true, true]);
    });

    it("redeems the code with the bundle id as the client and a client secret signed for it", async () => {
      await linkedAppleUser("person@example.com", "apple-subject-1");
      const started = await nativeStart({}, { purpose: "signIn" });

      expect((await finish(started, { identityToken: { sub: "apple-subject-1" } })).status).toBe(200);

      const secret = apple.clientSecrets().at(-1) ?? "";
      const payload = clientSecretClaims.parse(
        JSON.parse(Buffer.from(secret.split(".")[1] ?? "", "base64url").toString()),
      );
      expect(payload).toEqual({ iss: "TEAM123456", sub: APPLE_BUNDLE_ID, aud: "https://appleid.apple.com" });
    });

    it("links an Apple identity to the session's user, answers ok and tells the account's address", async () => {
      await server.close();
      const recorder = noticeRecorder();
      server = await listen(
        listenerWith(dataPool, {
          externalIdentityProviders: appleRegistry(),
          externalIdentityNoticeMailer: recorder.mailer,
        }),
      );
      const user = await makeUser("person@example.com");
      const { token } = await bearerOf("person@example.com");
      const started = await nativeStart({ Authorization: `Bearer ${token}` }, { purpose: "link" });

      const res = await finish(started, {
        identityToken: { sub: "apple-subject-1", email: "relay@privaterelay.appleid.example" },
      });

      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true });
      expect(await identities()).toEqual([
        {
          user_id: user.id,
          provider: "apple",
          issuer: apple.issuer.href,
          subject: "apple-subject-1",
          email_at_provider: "relay@privaterelay.appleid.example",
        },
      ]);
      // The sheet's code was redeemed by the bundle id, so its refresh token is revoked as the bundle id.
      expect(await refreshTokenClients()).toEqual([{ provider: "apple", client_id: APPLE_BUNDLE_ID, sealed: true }]);
      await vi.waitFor(() => expect(recorder.notices).toHaveLength(1));
      expect(recorder.notices).toEqual([
        { to: "person@example.com", kind: "externalIdentityLinked", provider: "apple", locale: "cs" },
      ]);
    });

    it("marks the app's session re-authenticated for a fresh sign-in, answers ok", async () => {
      const { token, sessionId } = await linkedAppleUser("person@example.com", "apple-subject-1");
      const started = await nativeStart({ Authorization: `Bearer ${token}` }, { purpose: "reauthenticate" });

      const res = await finish(started, { identityToken: { sub: "apple-subject-1", authTime: now() - 60 } });

      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true });
      expect(await markedSessions()).toEqual([sessionId]);
    });

    it.each([
      ["an auth_time older than five minutes", { authTime: Math.floor(Date.now() / 1000) - 600 }],
      ["no auth_time", {}],
    ])("refuses a re-authentication with %s and marks nothing", async (_name, overrides) => {
      const { token } = await linkedAppleUser("person@example.com", "apple-subject-1");
      const started = await nativeStart({ Authorization: `Bearer ${token}` }, { purpose: "reauthenticate" });

      const res = await finish(started, { identityToken: { sub: "apple-subject-1", ...overrides } });

      await expectRefused(res);
      expect(await markedSessions()).toEqual([]);
    });

    it("refuses a sign-in with an Apple identity no account has linked, issuing no session", async () => {
      await makeUser("person@example.com");
      const started = await nativeStart({}, { purpose: "signIn" });

      const res = await finish(started, { identityToken: { sub: "apple-unknown" } });

      await expectRefused(res, "external_sign_in_refused");
      expect(await sessionRows()).toEqual([]);
    });

    describe("accepting an invitation", () => {
      it("creates the account with the invitation's address and the sheet's name, and signs it in on iOS", async () => {
        const started = await nativeStart({}, { purpose: "acceptInvitation", invitationToken: await invite() });

        const res = await finish(started, {
          identityToken: { sub: "apple-invitee", email: "someone-else@example.com" },
          body: { fullName: { givenName: " Jane ", familyName: "Appleseed" } },
        });

        const { rows } = await pool.query<{ id: string; email: string; display_name: string | null }>(
          "SELECT id, email, display_name FROM users WHERE email <> 'admin@example.com'",
        );
        expect(rows).toEqual([{ id: expect.any(String), email: INVITEE, display_name: "Jane Appleseed" }]);
        await expectSignedInOnIos(res, { id: rows[0]?.id ?? "", email: INVITEE });
        expect(await identities()).toEqual([
          expect.objectContaining({ user_id: rows[0]?.id, provider: "apple", subject: "apple-invitee" }),
        ]);
        expect(await refreshTokenClients()).toEqual([{ provider: "apple", client_id: APPLE_BUNDLE_ID, sealed: true }]);
      });

      it("keeps the name the invitee chose over the sheet's", async () => {
        const started = await nativeStart(
          {},
          { purpose: "acceptInvitation", invitationToken: await invite(), displayName: "Nova" },
        );

        const res = await finish(started, { body: { fullName: { givenName: "Jane", familyName: "Appleseed" } } });

        expect(res.status).toBe(200);
        expect(await inviteeName()).toBe("Nova");
      });

      it.each([
        ["no fullName", undefined],
        ["empty name parts", { givenName: " ", familyName: null }],
        ["a name that is no usable display name", { givenName: "x".repeat(81) }],
      ])("leaves the account unnamed for %s", async (_name, fullName) => {
        const started = await nativeStart({}, { purpose: "acceptInvitation", invitationToken: await invite() });

        const res = await finish(started, { body: { fullName } });

        expect(res.status).toBe(200);
        expect(await inviteeName()).toBeNull();
      });
    });

    describe("refuses with external_sign_in_failed and creates nothing", () => {
      async function expectNothingCreated(res: Response, sessionsBefore: SessionRowView[]): Promise<void> {
        await expectRefused(res);
        expect(await sessionRows()).toEqual(sessionsBefore);
        expect((await identities()).map((row) => row.subject)).toEqual(["apple-subject-1"]);
      }

      it.each<[string, TestIdTokenOverrides]>([
        ["a wrong nonce", { nonce: "another-nonce" }],
        ["a wrong audience (the services id)", { aud: APPLE_SERVICES_ID }],
        ["a wrong issuer", { iss: "https://appleid.apple.com.example" }],
        ["a signature by an unpublished key", { foreignSignature: true }],
        ["an HS256 signature", { symmetricSignature: true }],
        ["an expired token", { expiresIn: -60 }],
      ])("an identity token with %s, before the code is redeemed", async (_name, overrides) => {
        await linkedAppleUser("person@example.com", "apple-subject-1");
        const sessions = await sessionRows();
        const started = await nativeStart({}, { purpose: "signIn" });
        const tokenRequests = apple.tokenRequestCount();

        const res = await finish(started, { identityToken: { sub: "apple-subject-1", ...overrides } });

        await expectNothingCreated(res, sessions);
        expect(apple.tokenRequestCount()).toBe(tokenRequests);
        // The state is spent: the same answer cannot be tried again.
        expect(await statesUsed()).toEqual([true, true]);
      });

      it("a code Apple refuses", async () => {
        await linkedAppleUser("person@example.com", "apple-subject-1");
        const sessions = await sessionRows();
        const started = await nativeStart({}, { purpose: "signIn" });

        const res = await finish(started, {
          identityToken: { sub: "apple-subject-1" },
          body: { authorizationCode: "a-code-apple-never-issued" },
        });

        await expectNothingCreated(res, sessions);
      });

      it("a code Apple redeems for another person", async () => {
        await linkedAppleUser("person@example.com", "apple-subject-1");
        const sessions = await sessionRows();
        const started = await nativeStart({}, { purpose: "signIn" });

        const res = await finish(started, {
          identityToken: { sub: "apple-subject-1" },
          codeIdToken: { sub: "apple-subject-2" },
        });

        await expectNothingCreated(res, sessions);
      });

      it("a used state", async () => {
        await linkedAppleUser("person@example.com", "apple-subject-1");
        const started = await nativeStart({}, { purpose: "signIn" });
        expect((await finish(started, { identityToken: { sub: "apple-subject-1" } })).status).toBe(200);
        const sessions = await sessionRows();

        const res = await finish(started, { identityToken: { sub: "apple-subject-1" } });

        await expectNothingCreated(res, sessions);
      });

      it("an expired state", async () => {
        await linkedAppleUser("person@example.com", "apple-subject-1");
        const sessions = await sessionRows();
        const started = await nativeStart({}, { purpose: "signIn" });
        // Production writes states valid for ten minutes; ageing the row stands in for waiting them out.
        await pool.query(
          "UPDATE external_sign_in_states SET expires_at = now() - interval '1 second' WHERE used_at IS NULL",
        );

        const res = await finish(started, { identityToken: { sub: "apple-subject-1" } });

        await expectNothingCreated(res, sessions);
      });

      it("a wrong verifier, which leaves the state for the right one", async () => {
        const { user } = await linkedAppleUser("person@example.com", "apple-subject-1");
        const sessions = await sessionRows();
        const started = await nativeStart({}, { purpose: "signIn" });
        const tokenRequests = apple.tokenRequestCount();

        const res = await finish(started, {
          identityToken: { sub: "apple-subject-1" },
          body: { handoffVerifier: newVerifier().verifier },
        });

        await expectNothingCreated(res, sessions);
        expect(apple.tokenRequestCount()).toBe(tokenRequests);
        expect(await statesUsed()).toEqual([true, false]);
        await expectSignedInOnIos(await finish(started, { identityToken: { sub: "apple-subject-1" } }), user);
      });

      it("another platform than the start's, which leaves the state unused", async () => {
        await linkedAppleUser("person@example.com", "apple-subject-1");
        const sessions = await sessionRows();
        const started = await nativeStart({}, { purpose: "signIn" }, "macos");

        const res = await finish(started, { identityToken: { sub: "apple-subject-1" } });

        await expectNothingCreated(res, sessions);
        expect(await statesUsed()).toEqual([true, false]);
      });

      it("an app's Google state, which stays unused", async () => {
        await linkedAppleUser("person@example.com", "apple-subject-1");
        const sessions = await sessionRows();
        const { verifier, challenge } = newVerifier();
        const startRes = await api.start(
          {},
          { provider: "google", purpose: "signIn", platform: "ios", handoffChallenge: challenge },
        );
        const state = new URL(startBody.parse(await startRes.json()).authorizeUrl).searchParams.get("state") ?? "";

        const res = await finish({ state, nonce: "unknown", verifier }, { identityToken: { sub: "apple-subject-1" } });

        await expectNothingCreated(res, sessions);
        expect(await statesUsed()).toEqual([true, false]);
      });

      it("a server without a bundle id, which leaves the state unused", async () => {
        await linkedAppleUser("person@example.com", "apple-subject-1");
        const sessions = await sessionRows();
        const started = await nativeStart({}, { purpose: "signIn" });
        const withoutBundle = await listen(
          listenerWith(dataPool, { externalIdentityProviders: appleRegistry({ bundleId: null }) }),
        );
        try {
          const res = await finish(started, {
            identityToken: { sub: "apple-subject-1" },
            base: withoutBundle.base,
          });

          await expectNothingCreated(res, sessions);
          expect(await statesUsed()).toEqual([true, false]);
        } finally {
          await withoutBundle.close();
        }
      });

      it("Apple's discovery failing", async () => {
        await linkedAppleUser("person@example.com", "apple-subject-1");
        const sessions = await sessionRows();
        const started = await nativeStart({}, { purpose: "signIn" });
        const unreachable = await listen(
          listenerWith(dataPool, {
            externalIdentityProviders: appleRegistry({ issuer: new URL("http://127.0.0.1:1/op") }),
          }),
        );
        try {
          const res = await finish(started, { identityToken: { sub: "apple-subject-1" }, base: unreachable.base });

          await expectNothingCreated(res, sessions);
        } finally {
          await unreachable.close();
        }
      });
    });

    it.each<[string, Record<string, unknown>, string]>([
      ["no state", { state: undefined }, "state"],
      ["no verifier", { handoffVerifier: undefined }, "handoffVerifier"],
      ["no identity token", { identityToken: undefined }, "identityToken"],
      ["an identity token over 8 KiB", { identityToken: "x".repeat(8 * 1024 + 1) }, "identityToken"],
      ["an empty authorization code", { authorizationCode: "" }, "authorizationCode"],
      ["the web platform", { platform: "web" }, "platform"],
      ["the android platform", { platform: "android" }, "platform"],
      ["a fullName that is no object", { fullName: "Jane Appleseed" }, "fullName"],
      ["a given name that is no string", { fullName: { givenName: 7 } }, "fullName"],
    ])("answers 400 validation_failed for %s and leaves the state unused", async (_name, body, field) => {
      const started = await nativeStart({}, { purpose: "signIn" });
      const tokenRequests = apple.tokenRequestCount();

      const res = await finish(started, { body });

      expect(res.status).toBe(400);
      expect(z.object({ code: z.string(), details: z.object({ field: z.string() }) }).parse(await res.json())).toEqual({
        code: "validation_failed",
        details: { field },
      });
      expect(await statesUsed()).toEqual([false]);
      expect(apple.tokenRequestCount()).toBe(tokenRequests);
    });
  });
});

describe("external sign-in: the invitation acceptance throttle", () => {
  let server: Listening;
  const api = createApi(() => server.base);

  beforeEach(async () => {
    await resetDatabase(pool);
    server = await listen(
      listenerWith(pool, {
        clientIpThrottle: createClientIpThrottle({
          limits: { invitationAccept: { maxEvents: 1, windowSeconds: 15 * 60 } },
        }),
      }),
    );
  });

  afterEach(() => server.close());

  const body = (token: string, extra: Record<string, unknown> = {}) => ({
    provider: "google",
    purpose: "acceptInvitation",
    platform: "web",
    invitationToken: token,
    ...extra,
  });

  it("keeps an unusable invitation counted, so the next acceptance answers 429", async () => {
    expect((await api.start({}, body("unknown-token"))).status).toBe(404);

    const res = await api.start({}, body("another-unknown-token"));

    expect(res.status).toBe(429);
    expect(errorBody.parse(await res.json()).code).toBe("rate_limited");
  });

  it("releases a refused display name, so the next acceptance is still counted afresh", async () => {
    expect((await api.start({}, body("unknown-token", { displayName: "   " }))).status).toBe(400);

    expect((await api.start({}, body("unknown-token"))).status).toBe(404);
  });

  it("releases a successful acceptance start, as the password acceptance releases a success", async () => {
    const admin = await makeUser("admin@example.com", "admin");
    const created = await runAsSystem("test", () =>
      withTransaction(pool, (client) =>
        createInvite(client, { email: INVITEE, invitedBy: admin.id, appBaseUrl: APP_BASE_URL, mailer: null }),
      ),
    );
    const token = new URLSearchParams(new URL(created.inviteUrl).hash.slice(1)).get("token") ?? "";

    expect((await api.start({}, body(token))).status).toBe(200);

    expect((await api.start({}, body("unknown-token"))).status).toBe(404);
  });

  it("does not count a sign-in start", async () => {
    expect((await api.start({}, SIGN_IN_BODY)).status).toBe(200);
    expect((await api.start({}, SIGN_IN_BODY)).status).toBe(200);
    expect((await api.start({}, body("unknown-token"))).status).toBe(404);
  });
});

/**
 * Waits until `count` connections wait, directly or behind another waiter, on a lock `holderPid` holds; fails after
 * five seconds. A second waiter for one row queues on the first waiter's tuple lock, not on the holder.
 */
async function waitUntilBlockedBy(holderPid: number, count = 1): Promise<void> {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const { rows } = await pool.query<{ pid: number; blockers: number[] }>(
      "SELECT pid, pg_blocking_pids(pid) AS blockers FROM pg_stat_activity WHERE cardinality(pg_blocking_pids(pid)) > 0",
    );
    const behindHolder = new Set<number>([holderPid]);
    let grown = true;
    while (grown) {
      grown = false;
      for (const row of rows) {
        if (!behindHolder.has(row.pid) && row.blockers.some((blocker) => behindHolder.has(blocker))) {
          behindHolder.add(row.pid);
          grown = true;
        }
      }
    }
    if (behindHolder.size - 1 >= count) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("no connection waited on the held lock within five seconds");
}

describe("external sign-in handoff throttle", () => {
  let server: Listening;

  beforeEach(async () => {
    await resetDatabase(pool);
    server = await listen(
      listenerWith(pool, {
        clientIpThrottle: createClientIpThrottle({
          limits: { externalSignInHandoff: { maxEvents: 1, windowSeconds: 15 * 60 } },
        }),
      }),
    );
  });

  afterEach(() => server.close());

  it("answers 429 rate_limited over its limit, before reading the body", async () => {
    const post = (body: string) =>
      fetch(`${server.base}${HANDOFF_PATH}`, { method: "POST", headers: { "Content-Type": "application/json" }, body });
    expect((await post(JSON.stringify({ handoff: "code", handoffVerifier: "verifier", platform: "ios" }))).status).toBe(
      401,
    );

    const res = await post("not json");

    expect(res.status).toBe(429);
    expect(errorBody.parse(await res.json()).code).toBe("rate_limited");
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
  });
});

describe("external sign-in callback throttle", () => {
  let server: Listening;
  const api = createApi(() => server.base);

  beforeEach(async () => {
    await resetDatabase(pool);
    server = await listen(
      listenerWith(pool, {
        clientIpThrottle: createClientIpThrottle({
          limits: { externalSignInCallback: { maxEvents: 1, windowSeconds: 15 * 60 } },
        }),
      }),
    );
  });

  afterEach(() => server.close());

  it("answers 429 rate_limited over its limit before reading the database", async () => {
    await makeUser("person@example.com");
    const { cookie } = await api.webSession("person@example.com");
    const started = await api.startLink(cookie);
    const redirected = await op.authorize(started.authorizeUrl);
    expect((await api.callback("?state=unknown", started.binding)).result).toBe("external_sign_in_failed");

    const res = await fetch(`${server.base}${CALLBACK_PATH}${redirected.search}`, {
      redirect: "manual",
      headers: { Cookie: `${EXTERNAL_SIGN_IN_COOKIE_NAME}=${started.binding}` },
    });

    expect(res.status).toBe(429);
    expect(errorBody.parse(await res.json()).code).toBe("rate_limited");
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
    const { rows } = await pool.query<{ used: boolean }>(
      "SELECT used_at IS NOT NULL AS used FROM external_sign_in_states",
    );
    expect(rows).toEqual([{ used: false }]);
    expect(await identities()).toEqual([]);
  });

  it("counts Apple's form post against the same budget, before its body is read", async () => {
    expect((await api.callback("?state=unknown", null)).result).toBe("external_sign_in_failed");

    const res = await fetch(`${server.base}/api/auth/external/callback/apple`, {
      method: "POST",
      redirect: "manual",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      // Over the form's 16 KiB: read, it would answer 413.
      body: `state=s&code=c&user=${"x".repeat(17 * 1024)}`,
    });

    expect(res.status).toBe(429);
    expect(errorBody.parse(await res.json()).code).toBe("rate_limited");
  });

  it("counts the native Apple completion against the same budget, before its body is read", async () => {
    expect((await api.callback("?state=unknown", null)).result).toBe("external_sign_in_failed");

    const res = await fetch(`${server.base}/api/auth/external/apple/native`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      // Not JSON: read, it would answer 400.
      body: "{",
    });

    expect(res.status).toBe(429);
    expect(errorBody.parse(await res.json()).code).toBe("rate_limited");
  });
});

describe("external sign-in callback on an unexpected failure", () => {
  it("still clears the binding, redirects with external_sign_in_failed and logs only the error's name", async () => {
    const closedPool = getTestPool({ max: 1 });
    await closedPool.end();
    const server = await listen(listenerWith(closedPool));
    const errors = vi.spyOn(logger, "error");
    try {
      const api = createApi(() => server.base);
      const state = randomBytes(32).toString("base64url");
      const binding = randomBytes(32).toString("base64url");

      const answer = await api.callback(`?code=secret-code&state=${state}`, binding);

      expect(answer.status).toBe(303);
      expect(answer.result).toBe("external_sign_in_failed");
      expect(answer.setCookie).toBe(CLEARED_BINDING);
      expect(errors).toHaveBeenCalledTimes(1);
      expect(errors.mock.calls[0]).toEqual([{ errorName: "Error" }, "external_sign_in_callback_failed"]);
      expect(JSON.stringify(errors.mock.calls)).not.toMatch(new RegExp(`secret-code|${state}|${binding}`));
    } finally {
      vi.restoreAllMocks();
      await server.close();
    }
  });
});
