import { createHash, randomBytes } from "node:crypto";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import { exportJWK, generateKeyPair, SignJWT, type CryptoKey, type JWK } from "jose";
import * as oidc from "openid-client";

/**
 * An in-process OpenID provider on `127.0.0.1` for tests: discovery, JWKS, an authorization endpoint that redirects
 * with a code, and a token endpoint (`client_secret_post`, PKCE S256) answering an RS256 ID token. A test sets the
 * next ID token's claims, including a wrong `iss`, `aud` or `nonce` or a foreign signing key, or makes the next token
 * request fail. `issueNativeAnswer` plays the app's own Sign in with Apple sheet: an identity token and a code that the
 * token endpoint redeems for `nativeClientId` without PKCE or `redirect_uri`. Every token response carries a new
 * refresh token, which the revocation endpoint (`client_secret_post`, as Apple's `/auth/revoke`) records when revoked.
 */

export interface TestOidcProviderOptions {
  clientId: string;
  /** The expected `client_secret`, or a check of it (Sign in with Apple's signed secret changes with every grant). */
  clientSecret: string | ((secret: string) => Promise<boolean>);
  /**
   * Whether the provider names itself with `iss` in the authorization response and advertises it (the default, as
   * Google and Microsoft do). Apple does neither.
   */
  authorizationResponseIss?: boolean;
  /** A second client (an app's bundle id) the token endpoint accepts, for the codes `issueNativeAnswer` issues. */
  nativeClientId?: string;
}

export interface TestIdTokenOverrides {
  sub?: string;
  /** `null` leaves the claim out. */
  email?: string | null;
  /** The `name` claim; left out when absent. */
  name?: string;
  /** The `auth_time` claim in seconds since the epoch; left out when absent. */
  authTime?: number;
  iss?: string;
  aud?: string;
  nonce?: string;
  /** `exp` this many seconds from now (default 300); negative for an expired token. */
  expiresIn?: number;
  /** Signs with a key the JWKS does not publish. */
  foreignSignature?: boolean;
  /** Signs with `HS256` and a random secret instead of the published RS256 key. */
  symmetricSignature?: boolean;
  /** Answers the token request without an ID token. */
  omit?: boolean;
}

export interface TestOidcProvider {
  /** Has a path, so its `href` has no trailing slash and equals the `iss` of the tokens it signs. */
  readonly issuer: URL;
  /** The registry's `execute` option for this plain-HTTP provider. */
  readonly execute: Array<(config: oidc.Configuration) => void>;
  setNextIdToken(overrides: TestIdTokenOverrides): void;
  /** The next token request answers 400 with this OAuth error. */
  refuseNextTokenRequest(error: string): void;
  /**
   * Follows an authorization URL like a browser and returns the callback URL the provider redirected to. With
   * `error`, the provider answers that error instead of a code.
   */
  authorize(authorizeUrl: string, options?: { error?: string }): Promise<URL>;
  /**
   * What the app's own sheet hands the app: an identity token for `nativeClientId` carrying `nonce` (and `identityToken`'s
   * overrides), and a one-time code whose redemption answers an ID token with `codeIdToken`'s overrides (by default the
   * identity token's `sub`).
   */
  issueNativeAnswer(input: {
    nonce: string;
    identityToken?: TestIdTokenOverrides;
    codeIdToken?: TestIdTokenOverrides;
  }): Promise<{ identityToken: string; authorizationCode: string }>;
  /** Every refresh token issued so far, oldest first. */
  issuedRefreshTokens(): string[];
  /** Every revocation request the provider accepted, oldest first. */
  revocations(): TestRevocation[];
  /**
   * The next revocation request is answered with `status` and, when given, the OAuth `error`, or its connection is
   * dropped without an answer (`"drop"`); it is not recorded.
   */
  failNextRevocation(answer: { status: number; error?: string } | "drop"): void;
  /** Token requests received so far. */
  tokenRequestCount(): number;
  /** The `client_secret` of every token request so far, oldest first. */
  clientSecrets(): string[];
  /** Every ID token issued so far, oldest first. */
  issuedIdTokens(): string[];
  stop(): Promise<void>;
}

export interface TestRevocation {
  clientId: string;
  token: string;
  tokenTypeHint: string | null;
}

interface PendingCode {
  clientId: string;
  /** `null` for a native code, redeemed without `redirect_uri`. */
  redirectUri: string | null;
  nonce: string | null;
  /** `null` for a native code, redeemed without PKCE. */
  codeChallenge: string | null;
  /** A native code's own ID token claims; a redirect's code uses `setNextIdToken`'s. */
  idToken: TestIdTokenOverrides | null;
}

const ISSUER_PATH = "/op";
const KEY_ID = "test-key";

async function readForm(req: IncomingMessage): Promise<URLSearchParams> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    if (!(chunk instanceof Buffer)) throw new Error("testOidcProvider: unexpected request chunk");
    chunks.push(chunk);
  }
  return new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
}

export async function startTestOidcProvider(options: TestOidcProviderOptions): Promise<TestOidcProvider> {
  const signing = await generateKeyPair("RS256", { extractable: true });
  const foreign = await generateKeyPair("RS256");
  const symmetric = new Uint8Array(randomBytes(32));
  const publicJwk: JWK = { ...(await exportJWK(signing.publicKey)), kid: KEY_ID, alg: "RS256", use: "sig" };
  const codes = new Map<string, PendingCode>();
  let nextIdToken: TestIdTokenOverrides = {};
  let nextTokenError: string | null = null;
  let tokenRequests = 0;
  const clientSecrets: string[] = [];
  const announcesIss = options.authorizationResponseIss ?? true;
  const { clientSecret } = options;
  const clientSecretMatches = (secret: string | null): Promise<boolean> =>
    secret === null
      ? Promise.resolve(false)
      : typeof clientSecret === "string"
        ? Promise.resolve(secret === clientSecret)
        : clientSecret(secret);
  const idTokens: string[] = [];
  const refreshTokens: string[] = [];
  const revocations: TestRevocation[] = [];
  let nextRevocationFailure: { status: number; error?: string } | "drop" | null = null;
  let issuer: URL | null = null;

  const requireIssuer = (): URL => {
    if (!issuer) throw new Error("testOidcProvider: not listening");
    return issuer;
  };

  async function signIdToken(overrides: TestIdTokenOverrides, clientId: string, nonce: string | null): Promise<string> {
    const claims: Record<string, unknown> = {};
    const email = overrides.email === undefined ? "person@example.com" : overrides.email;
    if (email !== null) claims.email = email;
    if (overrides.name !== undefined) claims.name = overrides.name;
    if (overrides.authTime !== undefined) claims.auth_time = overrides.authTime;
    const resolvedNonce = overrides.nonce ?? nonce;
    if (resolvedNonce !== null) claims.nonce = resolvedNonce;
    const key: CryptoKey | Uint8Array = overrides.symmetricSignature
      ? symmetric
      : overrides.foreignSignature
        ? foreign.privateKey
        : signing.privateKey;
    const now = Math.floor(Date.now() / 1000);
    const idToken = await new SignJWT(claims)
      .setProtectedHeader({ alg: overrides.symmetricSignature ? "HS256" : "RS256", kid: KEY_ID })
      .setIssuer(overrides.iss ?? requireIssuer().href)
      .setAudience(overrides.aud ?? clientId)
      .setSubject(overrides.sub ?? "subject-1")
      .setIssuedAt(now)
      .setExpirationTime(now + (overrides.expiresIn ?? 300))
      .sign(key);
    idTokens.push(idToken);
    return idToken;
  }

  async function handleToken(req: IncomingMessage, res: ServerResponse): Promise<void> {
    tokenRequests++;
    const form = await readForm(req);
    if (nextTokenError !== null) {
      const error = nextTokenError;
      nextTokenError = null;
      sendJson(res, 400, { error });
      return;
    }
    const secret = form.get("client_secret");
    if (secret !== null) clientSecrets.push(secret);
    const clientId = form.get("client_id");
    const knownClient = clientId === options.clientId || (clientId !== null && clientId === options.nativeClientId);
    if (!knownClient || !(await clientSecretMatches(secret))) {
      sendJson(res, 401, { error: "invalid_client" });
      return;
    }
    const code = form.get("code");
    const pending = code === null ? undefined : codes.get(code);
    if (code === null || !pending || pending.clientId !== clientId) {
      sendJson(res, 400, { error: "invalid_grant" });
      return;
    }
    codes.delete(code);
    const verifier = form.get("code_verifier");
    const pkceHolds =
      pending.codeChallenge === null
        ? verifier === null
        : createHash("sha256")
            .update(verifier ?? "", "utf8")
            .digest("base64url") === pending.codeChallenge;
    if (!pkceHolds || form.get("redirect_uri") !== pending.redirectUri) {
      sendJson(res, 400, { error: "invalid_grant" });
      return;
    }
    let overrides = pending.idToken;
    if (overrides === null) {
      overrides = nextIdToken;
      nextIdToken = {};
    }
    const refreshToken = randomBytes(24).toString("base64url");
    refreshTokens.push(refreshToken);
    sendJson(res, 200, {
      access_token: randomBytes(16).toString("base64url"),
      token_type: "Bearer",
      expires_in: 300,
      refresh_token: refreshToken,
      ...(overrides.omit ? {} : { id_token: await signIdToken(overrides, pending.clientId, pending.nonce) }),
    });
  }

  async function handleRevoke(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const form = await readForm(req);
    const failure = nextRevocationFailure;
    nextRevocationFailure = null;
    if (failure === "drop") {
      res.destroy();
      return;
    }
    if (failure !== null) {
      sendJson(res, failure.status, failure.error === undefined ? {} : { error: failure.error });
      return;
    }
    const clientId = form.get("client_id");
    const knownClient = clientId === options.clientId || (clientId !== null && clientId === options.nativeClientId);
    const token = form.get("token");
    if (!knownClient || !(await clientSecretMatches(form.get("client_secret")))) {
      sendJson(res, 401, { error: "invalid_client" });
      return;
    }
    if (token === null) {
      sendJson(res, 400, { error: "invalid_request" });
      return;
    }
    revocations.push({ clientId, token, tokenTypeHint: form.get("token_type_hint") });
    res.writeHead(200);
    res.end();
  }

  function handleAuthorize(url: URL, res: ServerResponse): void {
    const redirectUri = url.searchParams.get("redirect_uri");
    const state = url.searchParams.get("state");
    const codeChallenge = url.searchParams.get("code_challenge");
    if (
      url.searchParams.get("client_id") !== options.clientId ||
      redirectUri === null ||
      codeChallenge === null ||
      url.searchParams.get("code_challenge_method") !== "S256" ||
      url.searchParams.get("response_type") !== "code"
    ) {
      sendJson(res, 400, { error: "invalid_request" });
      return;
    }
    const target = new URL(redirectUri);
    const error = url.searchParams.get("test_error");
    if (error !== null) {
      target.searchParams.set("error", error);
    } else {
      const code = randomBytes(16).toString("base64url");
      codes.set(code, {
        clientId: options.clientId,
        redirectUri,
        nonce: url.searchParams.get("nonce"),
        codeChallenge,
        idToken: null,
      });
      target.searchParams.set("code", code);
    }
    if (state !== null) target.searchParams.set("state", state);
    if (announcesIss) target.searchParams.set("iss", requireIssuer().href);
    res.writeHead(302, { Location: target.href });
    res.end();
  }

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const base = requireIssuer();
    const route = url.pathname.startsWith(ISSUER_PATH) ? url.pathname.slice(ISSUER_PATH.length) : null;
    if (req.method === "GET" && route === "/.well-known/openid-configuration") {
      sendJson(res, 200, {
        issuer: base.href,
        authorization_endpoint: `${base.href}/authorize`,
        token_endpoint: `${base.href}/token`,
        jwks_uri: `${base.href}/jwks`,
        revocation_endpoint: `${base.href}/revoke`,
        response_types_supported: ["code"],
        subject_types_supported: ["public"],
        id_token_signing_alg_values_supported: ["RS256"],
        token_endpoint_auth_methods_supported: ["client_secret_post"],
        code_challenge_methods_supported: ["S256"],
        authorization_response_iss_parameter_supported: announcesIss,
      });
      return;
    }
    if (req.method === "GET" && route === "/jwks") {
      sendJson(res, 200, { keys: [publicJwk] });
      return;
    }
    if (req.method === "GET" && route === "/authorize") {
      handleAuthorize(url, res);
      return;
    }
    if (req.method === "POST" && route === "/revoke") {
      handleRevoke(req, res).catch((err: unknown) => {
        res.destroy(err instanceof Error ? err : new Error(String(err)));
      });
      return;
    }
    if (req.method === "POST" && route === "/token") {
      handleToken(req, res).catch((err: unknown) => {
        res.destroy(err instanceof Error ? err : new Error(String(err)));
      });
      return;
    }
    sendJson(res, 404, { error: "not_found" });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("testOidcProvider: no TCP address");
  issuer = new URL(`http://127.0.0.1:${address.port}${ISSUER_PATH}`);
  const listeningIssuer = issuer;

  return {
    issuer: listeningIssuer,
    execute: [oidc.allowInsecureRequests],
    setNextIdToken(overrides) {
      nextIdToken = overrides;
    },
    refuseNextTokenRequest(error) {
      nextTokenError = error;
    },
    async authorize(authorizeUrl, authorizeOptions = {}) {
      const url = new URL(authorizeUrl);
      if (authorizeOptions.error !== undefined) url.searchParams.set("test_error", authorizeOptions.error);
      const response = await fetch(url, { redirect: "manual" });
      const location = response.headers.get("location");
      if (response.status !== 302 || location === null) {
        throw new Error(`testOidcProvider: authorization answered ${response.status}`);
      }
      return new URL(location);
    },
    async issueNativeAnswer(input) {
      const clientId = options.nativeClientId;
      if (clientId === undefined) throw new Error("testOidcProvider: no nativeClientId");
      const identityOverrides = input.identityToken ?? {};
      const authorizationCode = randomBytes(16).toString("base64url");
      codes.set(authorizationCode, {
        clientId,
        redirectUri: null,
        nonce: null,
        codeChallenge: null,
        idToken: input.codeIdToken ?? { sub: identityOverrides.sub },
      });
      return { identityToken: await signIdToken(identityOverrides, clientId, input.nonce), authorizationCode };
    },
    issuedRefreshTokens: () => [...refreshTokens],
    revocations: () => revocations.map((revocation) => ({ ...revocation })),
    failNextRevocation(answer) {
      nextRevocationFailure = answer;
    },
    tokenRequestCount: () => tokenRequests,
    clientSecrets: () => [...clientSecrets],
    issuedIdTokens: () => [...idTokens],
    async stop() {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    },
  };
}
