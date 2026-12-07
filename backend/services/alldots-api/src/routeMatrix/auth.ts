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
    publicReason: "Issue #140: logging in is necessarily unauthenticated — it's how a session is obtained.",
  },
  {
    name: "password-reset request",
    method: "POST",
    path: "/api/auth/password-reset/request",
    surface: "api",
    public: true,
    tenancy: "anonymous",
    publicReason:
      "Issue #142: a forgotten password means there's no session yet; the response never reveals whether the email exists.",
  },
  {
    name: "password-reset consume",
    method: "POST",
    path: "/api/auth/password-reset/consume",
    surface: "api",
    public: true,
    tenancy: "anonymous",
    publicReason: "Issue #142: the single-use reset token itself is the credential presented here, not a session.",
  },
  {
    name: "first-account setup (API)",
    method: "POST",
    path: "/api/setup",
    surface: "api",
    public: true,
    tenancy: "anonymous",
    publicReason:
      "Issue #233: there is no user yet to authenticate as. Gated instead by SETUP_TOKEN and a hard 404 once any user exists.",
  },
  {
    name: "first-account setup wizard (view)",
    method: "GET",
    path: "/?page=setup&token=<setupToken>",
    surface: "view",
    public: true,
    tenancy: "anonymous",
    publicReason:
      "Issue #234: the wizard that calls the setup API above must itself be reachable before any account exists, for the same reason the API is public.",
  },
  {
    name: "accept invitation",
    method: "POST",
    path: "/api/invitations/accept",
    surface: "api",
    public: true,
    tenancy: "anonymous",
    publicReason:
      "Issue #1087: the invitee has no session yet. The single-use invitation token is the credential, and every unusable token gets the same 404.",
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
      "Issue sp-545873d1-ac08-40b5-8757-cb863de0799d: a person signs in, or accepts an invitation (issue sp-fd760416-6965-46e2-ab87-cf774e8a8b66), with an external identity before they have a session, so a start with the purpose signIn or acceptInvitation needs none. It reads no account; it stores a single-use state bound to an httpOnly browser cookie or to the app's handoff challenge, and an acceptance first requires a usable invitation token. A start with the purpose link or reauthenticate authenticates the caller and answers 401 without a session; the purpose is validated first, so a body without one answers 400. Every start counts under the externalSignInStart throttle.",
  },
  {
    name: "external sign-in callback",
    method: "GET",
    path: "/api/auth/external/callback?code=example-code&state=example-state",
    surface: "api",
    public: true,
    tenancy: "anonymous",
    publicReason:
      "Issue sp-5cd1455c-f99e-4e8f-84a1-83074c815f21: Google or Microsoft redirects the browser here, and a cookie is not a credential this route trusts. The single-use state, presented together with the httpOnly binding cookie set by the authenticated start route, is the credential; the link is written for the state's own user and session, both re-checked as active, and every unusable state ends as external_sign_in_failed.",
  },
  {
    name: "Apple sign-in form post",
    method: "POST",
    path: "/api/auth/external/callback/apple",
    surface: "api",
    public: true,
    tenancy: "anonymous",
    publicReason:
      "Issue sp-ce1bbdac-e93d-4b33-8a2d-5929cc5ac7d8: Sign in with Apple posts its answer here as a cross-site form from https://appleid.apple.com, which carries no cookie. The route trusts nothing it receives: it only stores the posted name on the open Apple state the posted state names, then redirects the browser with the same state and code to the shared callback, where the state together with its httpOnly binding cookie is the credential.",
  },
  {
    name: "Apple native sign-in",
    method: "POST",
    path: "/api/auth/external/apple/native",
    surface: "api",
    public: true,
    tenancy: "anonymous",
    publicReason:
      "Issue sp-184bc12f-dd18-4eab-90c5-4d11a67ca9e0: an iOS or macOS app completes its own Sign in with Apple sheet here, before it has a session. The open native Apple state is the credential, used only together with the verifier whose S256 challenge the app sent when it started, for the platform it started on; the identity token must be signed by Apple for the app's bundle id and carry that state's nonce, and Apple must redeem the sheet's code for the same person. A link or re-authentication is written for the state's own user and session; every refusal answers 400 with the shared callback's codes.",
  },
  {
    name: "external sign-in handoff",
    method: "POST",
    path: "/api/auth/external/handoff",
    surface: "api",
    public: true,
    tenancy: "anonymous",
    publicReason:
      "Issue sp-49d45a89-b99c-4874-a5e6-d95ee2f0da71: an iOS or macOS app has no session yet; this is how it obtains one after a Google or Microsoft sign-in. The one-time handoff code the callback sent through alldots://sign-in is the credential, valid for two minutes and redeemed only together with the verifier whose S256 challenge the app sent when it started, for the platform it started on; every refusal answers the same 401.",
  },
];
