import type { KeyObject } from "node:crypto";
import { SignJWT } from "jose";
import * as oidc from "openid-client";
import type { ExternalSignInProvider } from "./externalSignInStatesStore.js";

/** Google's and Microsoft's registered client and its stored secret. */
export interface ExternalIdentityProviderClient {
  clientId: string;
  clientSecret: string;
}

/**
 * Sign in with Apple's client: the services id is the `client_id` of the browser flow, the app's bundle id that of the
 * app's own sheet, and each grant's client secret is a JWT signed with the team's private key (see
 * `appleClientSecretPost`).
 */
export interface AppleSignInClient {
  teamId: string;
  keyId: string;
  servicesId: string;
  /** The iOS and macOS app's bundle id; `null` leaves the native flow unavailable. */
  bundleId: string | null;
  /** The `.p8` key, already parsed, so a malformed key fails at startup rather than at the first grant. */
  privateKey: KeyObject;
}

export interface ExternalIdentityProviderClients {
  google?: ExternalIdentityProviderClient;
  microsoft?: ExternalIdentityProviderClient;
  apple?: AppleSignInClient;
}

/**
 * Discovering Microsoft's `common` endpoint makes `openid-client` expect each ID token's issuer to be
 * `https://login.microsoftonline.com/<tid>/v2.0` for the token's own `tid`.
 */
const PROVIDER_ISSUERS: Record<ExternalSignInProvider, URL> = {
  google: new URL("https://accounts.google.com"),
  microsoft: new URL("https://login.microsoftonline.com/common/v2.0"),
  apple: new URL("https://appleid.apple.com"),
};

/** The `aud` Apple requires of a client secret, whatever issuer a test discovers instead. */
const APPLE_CLIENT_SECRET_AUDIENCE = "https://appleid.apple.com";
const APPLE_CLIENT_SECRET_LIFETIME_SECONDS = 5 * 60;

/**
 * `client_secret_post` with a client secret signed for each grant: `ES256` with the key id as `kid`, `iss` the team id,
 * `sub` the grant's client id (the services id, or the bundle id for the app's sheet), `aud` Apple, valid for five
 * minutes. Nothing long-lived is stored, so nothing has to be rotated
 * by hand. `openid-client` awaits a client authentication that returns a promise.
 */
function appleClientSecretPost(client: AppleSignInClient, clientId: string): oidc.ClientAuth {
  // `ClientAuth` is typed `void`, but the token request awaits it, as it does the library's own `PrivateKeyJwt`.
  // eslint-disable-next-line @typescript-eslint/no-misused-promises
  return async (_server, metadata, body) => {
    const now = Math.floor(Date.now() / 1000);
    const secret = await new SignJWT({})
      .setProtectedHeader({ alg: "ES256", kid: client.keyId })
      .setIssuer(client.teamId)
      .setSubject(clientId)
      .setAudience(APPLE_CLIENT_SECRET_AUDIENCE)
      .setIssuedAt(now)
      .setExpirationTime(now + APPLE_CLIENT_SECRET_LIFETIME_SECONDS)
      .sign(client.privateKey);
    body.set("client_id", metadata.client_id);
    body.set("client_secret", secret);
  };
}

const REQUEST_TIMEOUT_MS = 15_000;
/** Far above a discovery document, a JWKS or a token response. */
const RESPONSE_LIMIT_BYTES = 1024 * 1024;

export interface ExternalIdentityProviderRegistryOptions {
  clients: ExternalIdentityProviderClients;
  /** Tests point a provider at their local test provider. */
  issuers?: Partial<Record<ExternalSignInProvider, URL>>;
  /** Tests pass `allowInsecureRequests` for their plain-HTTP test provider. Runs after the registry's own. */
  execute?: Array<(config: oidc.Configuration) => void>;
}

export interface ExternalIdentityProviderRegistry {
  isAvailable(provider: ExternalSignInProvider): boolean;
  /** Throws for an unavailable provider; a failed discovery is retried by the next call. */
  configuration(provider: ExternalSignInProvider): Promise<oidc.Configuration>;
  /** Apple is configured with the app's bundle id, so the app's own Sign in with Apple sheet can be used. */
  isNativeAppleAvailable(): boolean;
  /**
   * Apple discovered with the bundle id as the client, for the app's sheet; throws when the native flow is unavailable.
   * A failed discovery is retried by the next call.
   */
  nativeAppleConfiguration(): Promise<oidc.Configuration>;
  /**
   * Apple discovered for the client a token was issued to (the services id or the bundle id), for revoking it; rejects
   * when neither configured client has that id.
   */
  appleConfigurationForClient(clientId: string): Promise<oidc.Configuration>;
}

/** Aborts the request through `abort` when the body passes the limit, which also ends the body stream. */
async function readCapped(response: Response, abort: AbortController): Promise<Uint8Array> {
  const reader: ReadableStreamDefaultReader<Uint8Array> | undefined = response.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const result = await reader.read();
      if (result.done) break;
      length += result.value.byteLength;
      if (length > RESPONSE_LIMIT_BYTES) {
        abort.abort();
        throw new Error("Identity provider response exceeds the size limit");
      }
      chunks.push(result.value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks);
}

/**
 * Every request to a provider is aborted after `REQUEST_TIMEOUT_MS` and its body is read to at most 1 MiB. Also used
 * for Apple's JWKS, which `jose` fetches to verify the app's identity token.
 */
export async function fetchFromIdentityProvider(url: string, options: RequestInit): Promise<Response> {
  const abort = new AbortController();
  const signals = [AbortSignal.timeout(REQUEST_TIMEOUT_MS), abort.signal];
  if (options.signal) signals.push(options.signal);
  const response = await fetch(url, { ...options, signal: AbortSignal.any(signals) });
  const body = await readCapped(response, abort);
  return new Response(body.byteLength === 0 ? null : body, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}

const boundedFetch: oidc.CustomFetch = (url, options) => fetchFromIdentityProvider(url, options);

export function createExternalIdentityProviderRegistry(
  options: ExternalIdentityProviderRegistryOptions,
): ExternalIdentityProviderRegistry {
  const discovered = new Map<ExternalSignInProvider | "appleNative", Promise<oidc.Configuration>>();

  function clientOf(
    provider: ExternalSignInProvider | "appleNative",
  ): { clientId: string; auth: oidc.ClientAuth } | null {
    if (provider === "apple" || provider === "appleNative") {
      const apple = options.clients.apple;
      const clientId = provider === "apple" ? apple?.servicesId : apple?.bundleId;
      return apple && clientId ? { clientId, auth: appleClientSecretPost(apple, clientId) } : null;
    }
    const client = options.clients[provider];
    return client ? { clientId: client.clientId, auth: oidc.ClientSecretPost(client.clientSecret) } : null;
  }

  function discover(provider: ExternalSignInProvider, client: { clientId: string; auth: oidc.ClientAuth }) {
    return oidc.discovery(
      options.issuers?.[provider] ?? PROVIDER_ISSUERS[provider],
      client.clientId,
      undefined,
      client.auth,
      {
        [oidc.customFetch]: boundedFetch,
        // Without it `openid-client` trusts an ID token from the token endpoint on TLS alone; with it every ID
        // token's signature is checked against the provider's JWKS.
        execute: [oidc.enableNonRepudiationChecks, ...(options.execute ?? [])],
      },
    );
  }

  function configurationOf(key: ExternalSignInProvider | "appleNative"): Promise<oidc.Configuration> {
    const client = clientOf(key);
    if (!client) return Promise.reject(new Error(`External identity provider "${key}" is not configured`));
    let configuration = discovered.get(key);
    if (!configuration) {
      configuration = discover(key === "appleNative" ? "apple" : key, client);
      discovered.set(key, configuration);
      configuration.catch(() => discovered.delete(key));
    }
    return configuration;
  }

  return {
    isAvailable: (provider) => options.clients[provider] !== undefined,
    configuration: (provider) => configurationOf(provider),
    isNativeAppleAvailable: () => clientOf("appleNative") !== null,
    nativeAppleConfiguration: () => configurationOf("appleNative"),
    appleConfigurationForClient: (clientId) => {
      const apple = options.clients.apple;
      if (apple?.servicesId === clientId) return configurationOf("apple");
      if (apple?.bundleId === clientId) return configurationOf("appleNative");
      return Promise.reject(new Error("No configured Apple client has the token's client id"));
    },
  };
}
