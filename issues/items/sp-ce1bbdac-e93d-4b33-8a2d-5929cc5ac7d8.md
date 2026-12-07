---
schemaVersion: 1
id: "sp-ce1bbdac-e93d-4b33-8a2d-5929cc5ac7d8"
title: "[external-sign-in 09/13] Sign in with Apple in the browser"
kind: "implementation"
state: "closed"
stateReason: "completed"
labels: ["spec:approved"]
parent: "sp-3c7ea0b2-213b-4437-bebe-38a4b4d1b48c"
assignees: []
milestone: null
createdAt: "2026-12-06T17:48:51.337Z"
updatedAt: "2026-12-06T21:57:22.518Z"
closedAt: "2026-12-06T21:57:22.518Z"
source: null
approval: {"specSha256":"dfc0d80b97ec79b9c758fca896297ece695a37362c6e91955639b68d55c06dba","source":"repository","actor":"dvdtrsnk (owner) in thr_tggfygynv7: approved the external sign-in plan, 2026-12-06","at":"2026-12-06T17:49:02.532Z"}
resolution: {"pullRequests":[],"commit":"47b1e84681194cf7c2397e60716a4b63c054dd07","at":"2026-12-06T21:57:22.518Z"}
---
**Blocked by:** sp-883cdfb2-8448-457e-8d5f-62675f34f273

## Context

Issues 01 to 07 of this batch run external sign-in for Google and Microsoft through one state
store, provider registry and callback (`GET /api/auth/external/callback`). Sign in with Apple
differs in three ways that this issue handles:

- Its client secret is a short-lived JWT signed with the team's ES256 key, not a stored string.
  The backend signs it itself for each grant, so no secret has to be rotated by hand.
- When the request asks for `name` or `email`, Apple answers the callback with an HTML form `POST`
  (`response_mode=form_post`) from `https://appleid.apple.com`. The API refuses a state-changing
  request from a foreign `Origin` (`originCheck.ts`), and a cross-site `POST` carries no
  `SameSite=Lax` cookie, so the binding cookie of a web state would be missing.
- The person's name arrives only on the first authorization, as a `user` form field, not in the
  ID token.

## Task

1. `apple` joins the provider checks of `user_external_identities` and `external_sign_in_states`
   (baseline edited in place); the states gain `provider_name text NULL`.
2. Configuration: `APPLE_SIGN_IN_TEAM_ID`, `APPLE_SIGN_IN_KEY_ID`, `APPLE_SIGN_IN_PRIVATE_KEY`
   (the `.p8` PEM), `APPLE_SIGN_IN_SERVICES_ID`, read in `serve.ts` and documented in both env
   examples; any of them unset leaves `apple` unavailable. `jose` moves to `@alldots/data`'s
   dependencies.
3. The registry discovers `https://appleid.apple.com`. Each grant authenticates with a client
   secret signed with `jose` (`ES256`, `kid` the key id, `iss` the team id, `sub` the services id,
   `aud` `https://appleid.apple.com`, five minutes of validity). Apple's authorization request asks
   for `openid name email` with `response_mode=form_post` and no `prompt`; `reauthenticate` (issue
   05) is refused at the start for `apple` with 400 `validation_failed` (field `provider`).
4. `POST /api/auth/external/callback/apple`, public, counted under `externalSignInCallback`
   before the body is read. The dispatcher exempts exactly this method and path from the
   same-origin check when the `Origin` is `https://appleid.apple.com` or absent. It reads an
   `application/x-www-form-urlencoded` body of at most 16 KiB with `state`, and `code` or `error`,
   and an optional `user` JSON whose `name.firstName` and `name.lastName` it stores, joined, on the
   open state (unknown, used or expired: stored nowhere). It then answers `303` to
   `/api/auth/external/callback` with the same `state` and `code` (or `error`) in the query, so the
   browser's same-site `GET` carries the binding cookie and the shared callback finishes the flow.
5. The shared callback uses the state's `provider_name` as the name of an account created by an
   invitation when the start gave no display name.
6. Route matrix entry with its `publicReason`; the tenancy and security document states the
   origin-check exemption and why.

## Touches

- backend/packages/data/package.json, backend/pnpm-lock.yaml
- backend/packages/data/src/db/migrations/0001_baseline.sql (user_external_identities, external_sign_in_states)
- backend/packages/data/src/auth/externalIdentityProviders.ts
- backend/packages/data/src/auth/externalSignInStatesStore.ts
- backend/packages/data/src/auth/externalSignInActions.ts
- backend/services/alldots-api/src/authHandler.ts, backend/services/alldots-api/src/app.ts
- backend/services/alldots-api/src/originCheck.ts, backend/services/alldots-api/src/serve.ts
- backend/services/alldots-api/src/routeMatrix/auth.ts
- backend/services/alldots-api/.env.example, deploy/shared/env/api.env.example
- docs/architecture/tenancy-and-security.md

## Scope

### In scope

- Sign in with Apple in the browser for `link`, `signIn` and `acceptInvitation`, on every platform
  the shared callback serves.

### Out of scope

- The native Apple flow without a browser: issue 10.
- Revoking Apple tokens on account deletion: issue 11.

## Acceptance criteria

- An Apple form post with a valid state is answered with a 303 to the shared callback, which links,
  signs in or accepts the invitation as for Google.
- The form post is not refused by the origin check from `https://appleid.apple.com`, and every
  other cross-origin `POST` still is.
- The token exchange presents a client secret JWT that verifies with the configured key and has the
  required claims.
- The first authorization's name becomes the display name of an account created by an invitation
  without a display name.
- A form body over 16 KiB answers 413; a malformed one 400 `validation_failed`.
- `apple` with missing configuration answers 400 `external_provider_unavailable` at the start.
