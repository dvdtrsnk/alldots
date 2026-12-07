---
status: accepted
date: 2026-12-07
area: [mobile]
supersedes: []
superseded-by: null
---

# The Apple app signs in with Apple, Google and Microsoft through the system's sheets

## Context

The backend's external sign-in (the `[external-sign-in]` issues, PR #2151) lets an iOS or macOS app sign in
without a password in two ways. For Google and Microsoft (and Apple in a browser) the app starts a state with
`POST /api/auth/external/start` and a `handoffChallenge`, the provider's page runs in a browser, and the callback
sends the browser to `alldots://sign-in?handoff=<code>` (or `?error=<code>`); the app redeems the code with its
verifier at `POST /api/auth/external/handoff`. For Apple there is also a native flow: `flow: "native"` answers a
`state` and a `nonce`, the app shows Apple's own sheet with that nonce, and sends the identity token and the
authorization code with the verifier to `POST /api/auth/external/apple/native`. Both answer `{ token, user }`
like the native password login. The backend issues left the apps' code and this record out of their scope.

[[2026-11-28-the-apple-app-opens-one-universal-link-for-password-resets]] fixed the app's external entry points at
two and requires an ADR for another; `alldots://sign-in` is one.
[[2026-10-24-mobile-backend-calls-through-shared-data-layer]] and
[[2026-11-15-mobile-http-client-is-ktor-and-the-session-lives-in-the-keychain]] decide where the calls and the
session live.

Rejected:

- Reading `alldots://sign-in` in the scene (`onOpenURL`). Any app can claim a custom scheme, and a scene handler
  would turn every such URL into an entry point; the browser session that started the sign-in catches its own
  callback and nothing else does.
- Apple through the browser on iOS and macOS. App Review expects the native sheet, which also needs no password
  typed into a web page.
- SwiftUI's `SignInWithAppleButton`. Its request closure is synchronous, while the nonce has to come from the server
  first, so it would need a state started before the person asks for one.
- Generating the verifier in Swift. Every other piece of the sign-in (the request bodies, the callback's parsing, the
  refusal codes) is shared Kotlin, and the verifier is part of the request contract.

## Decision

- **Entry point.** `alldots://sign-in` is the third external entry point of the Apple app, under the `alldots`
  scheme already registered for `alldots://oauth`. Only the `ASWebAuthenticationSession` that the login screen
  started (SwiftUI's `webAuthenticationSession`, callback `.customScheme("alldots")`) receives it; no scene reads it.
- **Where the decision lives.** The shared `LoginViewModel` starts a sign-in through the `SignInWithProvider` use case
  and the `AuthRepository` port, and asks the screen with an effect to show the provider (`OpenBrowser(url)` or
  `AskApple(nonce)`). The screen reports how the sheet ended (`BrowserReturned`, `AppleAuthorized`,
  `ProviderCancelled`, `ProviderFailed`); only the report of the sign-in waiting for one counts. `HttpAuthRepository`
  parses the callback: only scheme `alldots` with host `sign-in` and a `handoff` or `error` parameter is read; anything
  else is `INVALID_DATA` and sends nothing.
- **The verifier.** `:shared:data` generates it as 32 bytes of the platform's cryptographically secure generator
  (`SecRandomCopyBytes` on Apple, `SecureRandom` on the JVM and Android), encoded as unpadded base64url (43
  characters); the challenge is the unpadded base64url of its SHA-256 (`CC_SHA256`, `MessageDigest`). The verifier
  lives only in the memory of the ViewModel that started the sign-in: it is never stored, logged, or put in screen
  state. A sign-in interrupted by the end of the process starts over.
- **Apple's sheet.** The screen shows it through SwiftUI's `authorizationController` with the server's nonce as the
  request's `nonce`, unhashed, because the server compares the token's `nonce` claim with the one it issued. It asks
  for the name and the address; the name Apple gives on the first authorization is sent as `fullName`.
- **Entitlement.** The iOS app in every configuration and the macOS app in Release declare
  `com.apple.developer.applesignin` (`Default`). The macOS Debug build, signed ad hoc without a profile, does not, so
  its Apple sheet fails and the screen shows that the sign-in failed.
- **Outcomes.** A sign-in that ends with a session is kept exactly as a password sign-in is (Keychain, kept person,
  session status). A refusal the server names is a screen state: `external_sign_in_refused` (an identity linked to no
  account) is `NOT_LINKED`, `external_sign_in_cancelled` returns to the form without a notice, every other code and a
  `401` of the handoff are `FAILED`; a start the server cannot serve, including a provider it has not configured
  (`400 external_provider_unavailable`), is `UNAVAILABLE`.

## Consequences

- The Apple app now has three external entry points, not the two that
  [[2026-11-28-the-apple-app-opens-one-universal-link-for-password-resets]] counts: the OAuth callback
  `alldots://oauth`, the password-reset universal link and `alldots://sign-in`. That record's decision about the
  password-reset link still holds; this record only adds to its inventory of entry points.
- Sign-in with a provider works only for an identity already linked to an account; the app has no way to link one
  yet, and no way to accept an invitation with a provider.
- The Android app has no sign-in screen, so it renders none of this; the shared types already carry the flow when it
  gets one.
- A change of the callback's address, parameters or refusal codes on the server needs the shared parsing changed with
  it; `HttpAuthExternalSignInTest` pins the current contract.
