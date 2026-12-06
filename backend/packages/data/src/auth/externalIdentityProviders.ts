import * as oidc from "openid-client";
import type { ExternalSignInProvider } from "./externalSignInStatesStore.js";

export interface ExternalIdentityProviderClient {
  clientId: string;
  clientSecret: string;
}

/**
 * Discovering Microsoft's `common` endpoint makes `openid-client` expect each ID token's issuer to be
 * `https://login.microsoftonline.com/<tid>/v2.0` for the token's own `tid`.
 */
const PROVIDER_ISSUERS: Record<ExternalSignInProvider, URL> = {
  google: new URL("https://accounts.google.com"),
  microsoft: new URL("https://login.microsoftonline.com/common/v2.0"),
};

const REQUEST_TIMEOUT_MS = 15_000;
/** Far above a discovery document, a JWKS or a token response. */
const RESPONSE_LIMIT_BYTES = 1024 * 1024;

export interface ExternalIdentityProviderRegistryOptions {
  clients: Partial<Record<ExternalSignInProvider, ExternalIdentityProviderClient>>;
  /** Tests point a provider at their local test provider. */
  issuers?: Partial<Record<ExternalSignInProvider, URL>>;
  /** Tests pass `allowInsecureRequests` for their plain-HTTP test provider. Runs after the registry's own. */
  execute?: Array<(config: oidc.Configuration) => void>;
}

export interface ExternalIdentityProviderRegistry {
  isAvailable(provider: ExternalSignInProvider): boolean;
  /** Throws for an unavailable provider; a failed discovery is retried by the next call. */
  configuration(provider: ExternalSignInProvider): Promise<oidc.Configuration>;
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

/** Every request to a provider is aborted after `REQUEST_TIMEOUT_MS` and its body is read to at most 1 MiB. */
const boundedFetch: oidc.CustomFetch = async (url, options) => {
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
};

export function createExternalIdentityProviderRegistry(
  options: ExternalIdentityProviderRegistryOptions,
): ExternalIdentityProviderRegistry {
  const discovered = new Map<ExternalSignInProvider, Promise<oidc.Configuration>>();

  function discover(provider: ExternalSignInProvider, client: ExternalIdentityProviderClient) {
    return oidc.discovery(
      options.issuers?.[provider] ?? PROVIDER_ISSUERS[provider],
      client.clientId,
      undefined,
      oidc.ClientSecretPost(client.clientSecret),
      {
        [oidc.customFetch]: boundedFetch,
        // Without it `openid-client` trusts an ID token from the token endpoint on TLS alone; with it every ID
        // token's signature is checked against the provider's JWKS.
        execute: [oidc.enableNonRepudiationChecks, ...(options.execute ?? [])],
      },
    );
  }

  return {
    isAvailable: (provider) => options.clients[provider] !== undefined,
    configuration(provider) {
      const client = options.clients[provider];
      if (!client) return Promise.reject(new Error(`External identity provider "${provider}" is not configured`));
      let configuration = discovered.get(provider);
      if (!configuration) {
        configuration = discover(provider, client);
        discovered.set(provider, configuration);
        configuration.catch(() => discovered.delete(provider));
      }
      return configuration;
    },
  };
}
