---
status: accepted
date: 2026-12-19
area: [mobile]
supersedes: []
superseded-by: null
---

# The Apple tests run against a server and a session they own

## Context

The Apple test bundles are hosted in or launch the real app, and the app restores the session the Keychain holds and
the server it was signed in to. A test that ran on a machine whose simulator or Mac held a session of another server,
one that was no longer reachable, hung or failed for a reason that had nothing to do with the code under test, and the
UI flows that need a signed-in session with data skipped wherever no such session existed, so the pull requests that
changed them carried no evidence from those flows.

Rejected:

- Pointing the tests at a shared development server. It needs a network and an account the machine running the checks
  may not have, and the flows would change data other people use.
- A mock layer under the app. The flows exist to drive the real screens over the real shared layer and API; a mock
  would test the mock.
- Letting the tests use whatever session the simulator holds, as before. It is the cause of the hangs and skips above.

## Decision

- **A throwaway backend per run.** `mobile/scripts/ui-test-server.mjs` starts a Postgres in a temporary directory and
  the API of the built `backend/` on loopback ports, creates one owner, one space named `UI test space` with one
  project and one task through the API, prints one JSON line with the address and the credentials, and removes
  everything when it is stopped or when its parent is gone. `mobile/scripts/verify` and `mobile/scripts/check-changed.mjs` start it before
  the Apple UI tests and stop it after them, whatever the result, and a server that does not start fails that command.
- **A Debug launch environment.** A Debug build reads `ALLDOTS_UI_TEST_SERVER_URL`, `ALLDOTS_UI_TEST_EMAIL` and
  `ALLDOTS_UI_TEST_PASSWORD` (`UITestLaunch` in CoreKit) and then ends the stored session, uses that server and signs
  in, through the preview mechanism the app already has; `ALLDOTS_UI_TEST_SIGNED_OUT=1` ends the stored session
  without signing in. Only an `http` address of `127.0.0.1` or `localhost` with a port is accepted. The reading code
  is compiled under `#if DEBUG`, so a Release build ignores the variables.
- **An in-memory host.** The test action of the `Alldots` scheme launches its host app with `ALLDOTS_UNIT_TEST_HOST=1`,
  so the app that hosts the unit tests keeps session, server choice and offline data in memory.
- **Flows say which they are.** A UI flow that needs data launches with `launchSignedIn()`, one that needs the sign-in
  form with `launchSignedOut()`.

## Consequences

- A UI flow that needs more data adds it to the test server, not to a flow's own set-up.
- The Debug Info.plist allows plain HTTP to the local network; the Release plist does not.
- Running the UI tests needs a built `backend/`.
