import { randomBytes } from "node:crypto";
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
  const callback = async (search: string, binding: string | null): Promise<CallbackAnswer> => {
    const res = await fetch(`${base()}${CALLBACK_PATH}${search}`, {
      redirect: "manual",
      headers: binding === null ? {} : { Cookie: `${EXTERNAL_SIGN_IN_COOKIE_NAME}=${binding}` },
    });
    const locationHeader = res.headers.get("location");
    const location = locationHeader === null ? null : new URL(locationHeader);
    return {
      status: res.status,
      result: location?.searchParams.get("result") ?? null,
      location,
      setCookie: res.headers.get("set-cookie"),
      referrerPolicy: res.headers.get("referrer-policy"),
    };
  };
  /** Starts a link for the session, lets the provider answer, and presents its redirect with the binding. */
  const link = async (sessionCookie: string, authorizeOptions: { error?: string } = {}) => {
    const started = await startLink(sessionCookie);
    const redirected = await op.authorize(started.authorizeUrl, authorizeOptions);
    return callback(redirected.search, started.binding);
  };
  return { login, webSession, start, startLink, callback, link };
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

    it("answers 401 without a session and writes no state", async () => {
      const res = await api.start({});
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
      ["an unknown purpose", { ...LINK_BODY, purpose: "signIn" }],
      ["an unknown platform", { ...LINK_BODY, platform: "ios" }],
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
