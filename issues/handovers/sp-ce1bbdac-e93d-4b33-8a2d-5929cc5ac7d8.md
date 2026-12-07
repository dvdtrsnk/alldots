# sp-ce1bbdac-e93d-4b33-8a2d-5929cc5ac7d8 — [external-sign-in 09/13] Sign in with Apple in the browser

Repository-Issue: sp-ce1bbdac-e93d-4b33-8a2d-5929cc5ac7d8

## Delivered behavior

- **Schema** (baseline edited in place): `apple` in the provider checks of `user_external_identities` and
  `external_sign_in_states`; `external_sign_in_states.provider_name text NULL`.
- **`EXTERNAL_SIGN_IN_PROVIDERS`** is `["google", "microsoft", "apple"]`; the notice mails name it "Apple".
- **Registry** (`auth/externalIdentityProviders.ts`): `clients` is `ExternalIdentityProviderClients` (`google`,
  `microsoft`: `{ clientId, clientSecret }`; `apple`: `AppleSignInClient { teamId, keyId, servicesId, privateKey:
  KeyObject }`). Apple is discovered at `https://appleid.apple.com` with the services id as `client_id`; its client
  authentication (`appleClientSecretPost`) signs a new `client_secret` with `jose` for every token request: `ES256`,
  `kid` the key id, `iss` the team id, `sub` the services id, `aud` `https://appleid.apple.com`, `iat` now, `exp`
  `iat + 300`. `openid-client` types `ClientAuth` as `void` but awaits it (as its own `PrivateKeyJwt`); one
  `eslint-disable-next-line @typescript-eslint/no-misused-promises` says so.
- **Configuration** (`serve.ts`): `APPLE_SIGN_IN_TEAM_ID`, `APPLE_SIGN_IN_KEY_ID`, `APPLE_SIGN_IN_PRIVATE_KEY`,
  `APPLE_SIGN_IN_SERVICES_ID`; any unset or empty leaves Apple unavailable (400 `external_provider_unavailable`). The
  PEM is parsed with `createPrivateKey` at startup (a broken key stops the start); `\n` escapes are unescaped so the key
  fits on one env line. Documented in `services/alldots-api/.env.example` and `deploy/shared/env/api.env.example`.
  `jose` moved to `@alldots/data`'s dependencies (lockfile: only the importer section moved).
- **Start** (`startExternalSignIn`): input gains `formPostRedirectUri`. Apple gets `redirect_uri` = the form post URL,
  `scope=openid name email`, `response_mode=form_post`, no `prompt`/`max_age`; PKCE, state and nonce as for the
  others. `apple` + `reauthenticate` → `ValidationError` on `provider` (400 `validation_failed`), checked after the
  availability check and before any state is written.
- **`POST /api/auth/external/callback/apple`** (`authHandler.ts`): throttled under `externalSignInCallback` before the
  body is read; `readRawBody` capped at 16 KiB (413 over it); `parseAppleFormPost` requires
  `application/x-www-form-urlencoded`, one non-empty `state`, exactly one of `code`/`error`, each field at most once,
  and an optional `user` JSON object whose optional `name` object has optional string `firstName`/`lastName` (any
  other shape: 400 `validation_failed`, field `user`). The trimmed parts are joined with a space and normalized with
  `normalizeDisplayName`; a name that fails it (too long, NUL) is dropped, not a 400. A name is stored by
  `recordExternalSignInProviderName` (one guarded `UPDATE`: state hash, `provider = 'apple'`, unused, unexpired). The
  answer is always `303` to `<APP_BASE_URL>/api/auth/external/callback?state=…&code=…` (or `error=…`) with
  `Referrer-Policy: no-referrer` and `Cache-Control: no-store`, no cookie.
- **Same-origin exemption** (`originCheck.ts` `isAppleSignInFormPost`, used by `dispatch` in `app.ts`): `POST` to
  exactly `APPLE_SIGN_IN_FORM_POST_PATH` with `Origin` `https://appleid.apple.com` or absent.
- **Shared callback**: `CompleteExternalSignInInput` gains `formPostRedirectUri`; for an Apple state the grant is
  redeemed against the form post URL plus the forwarded query, so `redirect_uri` matches the authorization request.
  `ConsumedExternalSignInState.providerName`; an invitation's account name is the state's display name, else
  `providerName`, else the token's `name` claim.
- **Route matrix**: "Apple sign-in form post" (public, anonymous, `publicReason`). **Exports**:
  `recordExternalSignInProviderName` (frozen surface updated), types `AppleSignInClient`,
  `ExternalIdentityProviderClients`.
- **Docs**: Apple's differences under "External identities", the exemption and why under "Same-origin check".

## Deviations and notes

- An Apple sign-in counts twice against `externalSignInCallback` (the form post and the shared `GET`).
- The test OIDC provider (`testSupport/testOidcProvider.ts`, not in Touches) gained a `clientSecret` check function,
  `clientSecrets()`, and `authorizationResponseIss: false` (Apple sends no `iss` and the forward drops it).
- Not in Touches: `externalIdentityNoticeMail.ts` (Apple's product name), the test files, `publicSurface.test.ts`,
  `tenantIsolationRoutes.test.ts`, `originCheck*.test.ts`.
- The existing "unknown provider" case now uses `github`; `apple` without configuration is in the
  `external_provider_unavailable` case.

## Tests

- `externalSignInActions.test.ts`, describe "Sign in with Apple": the grant's `client_secret` verifies with the
  configured public key (`jwtVerify`), header `{ alg: ES256, kid }`, payload exactly `iss`/`sub`/`aud`/`iat`/`exp`,
  `exp - iat = 300`; a new secret per grant; a secret signed with another key is refused by the provider →
  `external_sign_in_failed`; `reauthenticate` refused with `ValidationError` on `provider`, no state;
  `recordExternalSignInProviderName` stores on an open Apple state, not on a Google or unknown one.
- `externalSignInHttp.test.ts`, describe "Sign in with Apple in the browser" (runtime-role pool): the authorization
  parameters; reauthenticate 400; form post → 303 with exactly `state` and `code`, no cookie → shared callback links
  (provider `apple`); sign-in with a linked Apple identity; `error` forwarded → `external_sign_in_cancelled`;
  invitation: Apple's name when none chosen, the chosen one otherwise, a lone first name, no `user` → no name, an
  unusable name dropped; name stored only on an open Apple state (unknown, used, expired, Google state store nothing);
  413 over 16 KiB; ten malformed forms → 400 `validation_failed`, nothing stored. Throttle describe: the form post is
  counted before its oversized body is read (429, not 413).
- `originCheck.test.ts` (dispatcher): Apple's origin to its path passes (303); a foreign origin to it → 403; Apple's
  origin to `/api/auth/logout` → 403, session intact. `originCheck.unit.test.ts`: `isAppleSignInFormPost` for every
  method, origin and path variant.
- `tenantIsolationRoutes.test.ts`: "Apple sign-in form post" — an anonymous post naming A's state answers like a random
  state, stores no name and leaves A's state unused.
- Mutation check: dropping the origin exemption, the Apple grant URL, the `provider = 'apple'` guard or the
  `providerName` fallback each fails its tests.
- Ran: `format`, `format:check`, `lint`, `pnpm -r run build`, `test:unit`, `check:boundaries`, `check:write-safety`,
  and the integration files `externalSignInHttp`, `externalSignInActions`, `publicSurface`, `tenantIsolationRoutes`,
  `originCheck`, `routeMatrix`, `cacheControl`, `tenantPurge`, `authHandler` (1190).

## Notes for dependants

- Issue 10 (native Apple) adds its own flow; the registry's Apple client authentication and `AppleSignInClient` can be
  reused for a native client id if it needs one.
- Issue 11 (revoke) needs the same signed client secret for Apple's `/auth/revoke`; `appleClientSecretPost` is
  module-private today.
