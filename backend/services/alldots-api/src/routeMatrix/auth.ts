import type { RouteMatrixEntry } from "../routeMatrix.js";
import { EXAMPLE_ID } from "./exampleId.js";

/**
 * Also holds first-account setup (`/api/setup` and its wizard view) and `/api/invitations/accept`,
 * which the matrix order places here.
 */
export const AUTH_ROUTES: RouteMatrixEntry[] = [
  {
    name: "login",
    method: "POST",
    path: "/api/auth/login",
    surface: "api",
    public: true,
    tenancy: "anonymous",
    publicReason: "Logging in is necessarily unauthenticated — it's how a session is obtained.",
  },
  {
    name: "password-reset request",
    method: "POST",
    path: "/api/auth/password-reset/request",
    surface: "api",
    public: true,
    tenancy: "anonymous",
    publicReason:
      "A forgotten password means there's no session yet; the response never reveals whether the email exists.",
  },
  {
    name: "password-reset consume",
    method: "POST",
    path: "/api/auth/password-reset/consume",
    surface: "api",
    public: true,
    tenancy: "anonymous",
    publicReason: "The single-use reset token itself is the credential presented here, not a session.",
  },
  {
    name: "first-account setup (API)",
    method: "POST",
    path: "/api/setup",
    surface: "api",
    public: true,
    tenancy: "anonymous",
    publicReason:
      "There is no user yet to authenticate as. Gated instead by SETUP_TOKEN and a hard 404 once any user exists.",
  },
  {
    name: "first-account setup wizard (view)",
    method: "GET",
    path: "/?page=setup&token=<setupToken>",
    surface: "view",
    public: true,
    tenancy: "anonymous",
    publicReason:
      "The wizard that calls the setup API above must itself be reachable before any account exists, for the same reason the API is public.",
  },
  {
    name: "accept invitation",
    method: "POST",
    path: "/api/invitations/accept",
    surface: "api",
    public: true,
    tenancy: "anonymous",
    publicReason:
      "The invitee has no session yet. The single-use invitation token is the credential, and every unusable token gets the same 404.",
  },
  { name: "logout", method: "POST", path: "/api/auth/logout", surface: "api", public: false, tenancy: "account" },
  {
    name: "list sessions",
    method: "GET",
    path: "/api/auth/sessions",
    surface: "api",
    public: false,
    tenancy: "account",
  },
  {
    name: "revoke session",
    method: "POST",
    path: `/api/auth/sessions/${EXAMPLE_ID}/revoke`,
    surface: "api",
    public: false,
    tenancy: "account",
  },
  // prettier-ignore
  { name: "revoke other sessions", method: "POST", path: "/api/auth/sessions/revoke-others", surface: "api", public: false, tenancy: "account" },
  {
    name: "set self person",
    method: "PUT",
    path: "/api/auth/self-person",
    surface: "api",
    public: false,
    tenancy: "tenant",
  },
  {
    name: "current session",
    method: "GET",
    path: "/api/auth/session",
    surface: "api",
    public: false,
    tenancy: "account",
  },
  {
    name: "change password",
    method: "POST",
    path: "/api/auth/password-change",
    surface: "api",
    public: false,
    tenancy: "account",
  },
  {
    name: "set first password",
    method: "POST",
    path: "/api/auth/password-set",
    surface: "api",
    public: false,
    tenancy: "account",
  },
  {
    name: "sign-in methods",
    method: "GET",
    path: "/api/auth/methods",
    surface: "api",
    public: false,
    tenancy: "account",
  },
  {
    name: "unlink external identity",
    method: "POST",
    path: `/api/auth/external/identities/${EXAMPLE_ID}/unlink`,
    surface: "api",
    public: false,
    tenancy: "account",
  },
  {
    name: "start external sign-in",
    method: "POST",
    path: "/api/auth/external/start",
    surface: "api",
    public: true,
    tenancy: "anonymous",
    publicReason:
      "A person signs in, or accepts an invitation, with an external identity before they have a session, so a start with the purpose signIn or acceptInvitation needs none. It reads no account; it stores a single-use state bound to an httpOnly browser cookie or to the app's handoff challenge, and an acceptance first requires a usable invitation token. A start with the purpose link or reauthenticate authenticates the caller and answers 401 without a session; the purpose is validated first, so a body without one answers 400. Every start counts under the externalSignInStart throttle.",
  },
  {
    name: "external sign-in callback",
    method: "GET",
    path: "/api/auth/external/callback?code=example-code&state=example-state",
    surface: "api",
    public: true,
    tenancy: "anonymous",
    publicReason:
      "Google or Microsoft redirects the browser here, and a cookie is not a credential this route trusts. The single-use state, presented together with the httpOnly binding cookie set by the authenticated start route, is the credential; the link is written for the state's own user and session, both re-checked as active, and every unusable state ends as external_sign_in_failed. An app's state has no cookie, so its link and re-authentication write nothing here: the callback stores the verified identity for the state's user and session and sends the app a one-time completion code, which only POST /api/auth/external/finish with that session and the app's verifier redeems.",
  },
  {
    name: "Apple sign-in form post",
    method: "POST",
    path: "/api/auth/external/callback/apple",
    surface: "api",
    public: true,
    tenancy: "anonymous",
    publicReason:
      "Sign in with Apple posts its answer here as a cross-site form from https://appleid.apple.com, which carries no cookie. The route trusts nothing it receives: it only stores the posted name on the open Apple state the posted state names, then redirects the browser with the same state and code to the shared callback, where the state together with its httpOnly binding cookie is the credential.",
  },
  {
    name: "Apple native sign-in",
    method: "POST",
    path: "/api/auth/external/apple/native",
    surface: "api",
    public: true,
    tenancy: "anonymous",
    publicReason:
      "An iOS or macOS app completes its own Sign in with Apple sheet here, before it has a session. The open native Apple state is the credential, used only together with the verifier whose S256 challenge the app sent when it started, for the platform it started on; the identity token must be signed by Apple for the app's bundle id and carry that state's nonce, and Apple must redeem the sheet's code for the same person. A link or re-authentication is written for the state's own user and session; every refusal answers 400 with the shared callback's codes.",
  },
  {
    name: "external sign-in handoff",
    method: "POST",
    path: "/api/auth/external/handoff",
    surface: "api",
    public: true,
    tenancy: "anonymous",
    publicReason:
      "An iOS or macOS app has no session yet; this is how it obtains one after a Google or Microsoft sign-in. The one-time handoff code the callback sent through alldots://sign-in is the credential, valid for two minutes and redeemed only together with the verifier whose S256 challenge the app sent when it started, for the platform it started on; every refusal answers the same 401.",
  },
  {
    name: "finish external sign-in",
    method: "POST",
    path: "/api/auth/external/finish",
    surface: "api",
    public: false,
    tenancy: "account",
  },
];
