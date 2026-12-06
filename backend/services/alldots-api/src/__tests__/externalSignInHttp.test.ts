import { createHash, randomBytes } from "node:crypto";
import { createServer, type RequestListener, type Server } from "node:http";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Pool } from "pg";
import { z } from "zod";
import { runAsSystem } from "@alldots/shared";
import { getTestPool, resetDatabase, tenantForNextTestUser } from "@alldots/data/testSupport";
import { startTestOidcProvider, type TestOidcProvider } from "@alldots/data/testSupport/testOidcProvider";
import {
  createExternalIdentityProviderRegistry,
  createUser,
  deviceFromUserAgent,
  hashPassword,
  revokeUserSession,
  suspendAccount,
  withTransaction,
  type ExternalIdentityProviderRegistry,
  type PasswordResetMailer,
  type UserRow,
} from "@alldots/data";
import {
  createAuthRequestListener,
  EXTERNAL_SIGN_IN_COOKIE_NAME,
  SESSION_COOKIE_NAME,
  type AuthRequestListenerOptions,
} from "../authHandler.js";
import { createClientIpThrottle } from "../clientIpThrottle.js";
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

async function makeUser(email: string, role?: "admin"): Promise<UserRow> {
  return createUser(pool, {
    tenantId: await tenantForNextTestUser(pool),
    email,
    passwordHash: await (passwordHash ??= hashPassword(PASSWORD)),
    ...(role ? { role } : {}),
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
  const api = createApi(() => server.base);

  beforeEach(async () => {
    await resetDatabase(pool);
    server = await listen(listenerWith(pool));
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

    it("answers 401 for a body without a purpose and without a session", async () => {
      const res = await api.start({}, {});
      expect(res.status).toBe(401);
      expect(await stateCount()).toBe(0);
    });

    it("answers 401 for a native session, which carries no browser cookie", async () => {
      await makeUser("person@example.com");
      const { token } = tokenBody.parse(await (await api.login("person@example.com", "ios")).json());

      const res = await api.start({ Authorization: `Bearer ${token}` });

      expect(res.status).toBe(401);
      expect(await stateCount()).toBe(0);
    });

    it("answers 400 external_provider_unavailable for a provider without credentials and writes no state", async () => {
      await makeUser("person@example.com");
      const { cookie } = await api.webSession("person@example.com");

      const res = await api.start({ Cookie: cookie }, { ...LINK_BODY, provider: "microsoft" });

      expect(res.status).toBe(400);
      expect(errorBody.parse(await res.json()).code).toBe("external_provider_unavailable");
      expect(res.headers.get("set-cookie")).toBeNull();
      expect(await stateCount()).toBe(0);
    });

    it.each([
      ["an unknown provider", { ...LINK_BODY, provider: "apple" }],
      ["an unknown purpose", { ...LINK_BODY, purpose: "merge" }],
      ["an unknown platform", { ...LINK_BODY, platform: "android" }],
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
    platform: "ios" | "macos",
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
    platform: "ios" | "macos" = "ios",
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

  it("links an identity for an iOS Bearer session and answers the app with result=linked and no cookie", async () => {
    const user = await makeUser("person@example.com");
    const { challenge } = newVerifier();
    const res = await nativeStart("ios", challenge, await bearer("person@example.com", "ios"), "link");
    expect(res.status).toBe(200);
    expect(res.headers.get("set-cookie")).toBeNull();
    op.setNextIdToken({ sub: "google-subject-1" });
    const redirected = await op.authorize(startBody.parse(await res.json()).authorizeUrl);

    const answer = await appCallback(redirected.search);

    expect(answer.status).toBe(302);
    expect(answer.location?.href).toBe("alldots://sign-in?result=linked");
    expect(answer.cookies).toEqual([]);
    expect(answer.referrerPolicy).toBe("no-referrer");
    expect(await identities()).toEqual([
      expect.objectContaining({ user_id: user.id, subject: "google-subject-1", provider: "google" }),
    ]);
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

/** Waits until some connection waits on a lock `holderPid` holds; fails after five seconds. */
async function waitUntilBlockedBy(holderPid: number): Promise<void> {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const { rows } = await pool.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))",
      [holderPid],
    );
    if ((rows[0]?.n ?? 0) > 0) return;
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
