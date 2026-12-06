import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import * as oidc from "openid-client";
import { appleNativeFullName, verifyAppleNativeAnswer } from "../auth/appleNativeSignIn.js";
import { logger } from "../auth/logger.js";
import { startTestOidcProvider, type TestOidcProvider } from "../testSupport/testOidcProvider.js";

const BUNDLE_ID = "com.example.alldots";
const SECRET = "native-secret";
/** Nothing listens on port 1 of the loopback, so a request there fails at once. */
const UNREACHABLE = "http://127.0.0.1:1";

describe("verifyAppleNativeAnswer", () => {
  let apple: TestOidcProvider;

  beforeAll(async () => {
    apple = await startTestOidcProvider({ clientId: "services-id", nativeClientId: BUNDLE_ID, clientSecret: SECRET });
  });

  afterAll(() => apple.stop());

  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** Apple's metadata with the test provider's issuer, any endpoint replaced, and the bundle id as the client. */
  function configuration(endpoints: { jwks_uri?: string; token_endpoint?: string } = {}): oidc.Configuration {
    const issuer = apple.issuer.href;
    const config = new oidc.Configuration(
      { issuer, jwks_uri: `${issuer}/jwks`, token_endpoint: `${issuer}/token`, ...endpoints },
      BUNDLE_ID,
      undefined,
      oidc.ClientSecretPost(SECRET),
    );
    oidc.allowInsecureRequests(config);
    return config;
  }

  it("answers the identity both the identity token and the redeemed code vouch for", async () => {
    const answer = await apple.issueNativeAnswer({
      nonce: "the-nonce",
      identityToken: { sub: "apple-subject", email: "relay@privaterelay.appleid.example" },
    });

    const identity = await verifyAppleNativeAnswer(configuration(), { ...answer, nonce: "the-nonce" });

    expect(identity).toEqual({
      issuer: apple.issuer.href,
      subject: "apple-subject",
      email: "relay@privaterelay.appleid.example",
      // The redemption's refresh token, issued to the bundle id, kept to revoke at account deletion.
      refreshToken: { clientId: BUNDLE_ID, token: apple.issuedRefreshTokens().at(-1) },
    });
  });

  it("answers no email when the identity token carries none", async () => {
    const answer = await apple.issueNativeAnswer({ nonce: "n", identityToken: { sub: "apple-subject", email: null } });

    const identity = await verifyAppleNativeAnswer(configuration(), { ...answer, nonce: "n" });

    expect(identity?.email).toBeNull();
  });

  it("refuses a re-authentication's token without auth_time as a warning, before the code is redeemed", async () => {
    const warn = vi.spyOn(logger, "warn");
    const answer = await apple.issueNativeAnswer({ nonce: "n", identityToken: { sub: "apple-subject" } });
    const tokenRequests = apple.tokenRequestCount();

    const identity = await verifyAppleNativeAnswer(configuration(), { ...answer, nonce: "n", maxAuthAgeSeconds: 300 });

    expect(identity).toBeNull();
    expect(warn.mock.calls).toEqual([[{ reason: "auth_time_missing" }, "apple_native_sign_in_refused"]]);
    expect(apple.tokenRequestCount()).toBe(tokenRequests);
  });

  it("logs unreachable keys as an error with only the error's name, and redeems nothing", async () => {
    const error = vi.spyOn(logger, "error");
    const answer = await apple.issueNativeAnswer({ nonce: "n", identityToken: { sub: "apple-subject" } });
    const tokenRequests = apple.tokenRequestCount();

    const identity = await verifyAppleNativeAnswer(configuration({ jwks_uri: `${UNREACHABLE}/jwks` }), {
      ...answer,
      nonce: "n",
    });

    expect(identity).toBeNull();
    expect(error.mock.calls).toEqual([[{ errorName: expect.any(String) }, "apple_native_keys_unavailable"]]);
    expect(JSON.stringify(error.mock.calls)).not.toContain(answer.identityToken);
    expect(apple.tokenRequestCount()).toBe(tokenRequests);
  });

  it("logs an unreachable token endpoint as an error, never with the code", async () => {
    const error = vi.spyOn(logger, "error");
    const warn = vi.spyOn(logger, "warn");
    const answer = await apple.issueNativeAnswer({ nonce: "n", identityToken: { sub: "apple-subject" } });

    const identity = await verifyAppleNativeAnswer(configuration({ token_endpoint: `${UNREACHABLE}/token` }), {
      ...answer,
      nonce: "n",
    });

    expect(identity).toBeNull();
    expect(error.mock.calls).toEqual([
      [{ errorName: expect.any(String), code: undefined }, "apple_native_code_redemption_failed"],
    ]);
    expect(warn).not.toHaveBeenCalled();
    expect(JSON.stringify(error.mock.calls)).not.toContain(answer.authorizationCode);
  });

  it("logs a code Apple refuses as a warning with the library's code", async () => {
    const warn = vi.spyOn(logger, "warn");
    const answer = await apple.issueNativeAnswer({ nonce: "n", identityToken: { sub: "apple-subject" } });

    const identity = await verifyAppleNativeAnswer(configuration(), {
      identityToken: answer.identityToken,
      authorizationCode: "never-issued",
      nonce: "n",
    });

    expect(identity).toBeNull();
    expect(warn.mock.calls).toEqual([[{ reason: "OAUTH_RESPONSE_BODY_ERROR" }, "apple_native_sign_in_refused"]]);
  });
});

describe("appleNativeFullName", () => {
  it.each<[string, string | null, string | null, string | null]>([
    ["both parts, trimmed and joined", " Jane ", " Appleseed ", "Jane Appleseed"],
    ["a lone given name", "Jane", null, "Jane"],
    ["a lone family name", null, "Appleseed", "Appleseed"],
    ["no parts", null, null, null],
    ["blank parts", " ", "", null],
    ["a name too long for a display name", "x".repeat(81), null, null],
    ["a name with a NUL", "Ja\u0000ne", null, null],
  ])("%s", (_name, givenName, familyName, expected) => {
    expect(appleNativeFullName(givenName, familyName)).toBe(expected);
  });
});
