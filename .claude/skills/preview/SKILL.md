---
name: preview
description: Phase 2 of the work on this repository - start or refresh the thread's own preview backend on the Mac mini and publish a RoamRun build of the dev variant of the iOS app that talks to it, so the user can try the branch on the phone or in the simulator. Use when the user asks for a preview, wants to try the work on the phone or in the simulator, says "preview", "roamrun", "pošli na telefon" or "chci to vyzkoušet", or invokes /preview. Never start it on your own.
---

# Preview: the thread's backend and a RoamRun build

A preview is one backend and one database per bb thread on the Mac mini, reachable over the tailnet, plus an Ad Hoc
build of the app that starts on it and signs the preview's test user in by itself. It is how the user tries the branch
on a real phone. The manager is `deploy/preview/preview.mjs` (see `deploy/preview/README.md`); this skill drives it.

## When

Only when the user asks for it (phase 2 in `.bb/AGENTS.md`). The user moves between development and preview as often as
they like; each run builds what is committed now. Do not run it to verify your own work, and never as part of `finish`.

## Steps

`BB_THREAD_ID` is set by bb in every thread's shell and holds this thread's id (`bb status` shows it); the script
`~/.bb/skills/alldots-roamrun/scripts/roamrun-build.sh` belongs to the `alldots-roamrun` skill, which bb installs for
the user on the Mac mini, so look there when it is missing.

1. **Commit what should be tried.** The app build is made from a committed ref; uncommitted changes are not in it.
2. **Start or refresh the backend** from this thread's worktree (the checkout, not the main one):

   ```
   node deploy/preview/preview.mjs up --thread "$BB_THREAD_ID" --worktree "$(git rev-parse --show-toplevel)"
   ```

   It builds the backend, creates the database (again when the baseline migrations changed), starts the backend,
   publishes it with `tailscale serve` and prints JSON with `label`, `version`, `url`, `email` and `password`.
   **The first run of a thread renames the thread** to `(0.1.0-T12-slug) Earlier title`; later runs keep the label.
   Run it with a 600000 ms timeout.
3. **For a change that reaches the app,** record one more iteration and build. The build publishes in the same run, so
   first confirm that `grep -nE 'TUIST_ALLDOTS_VARIANT=dev|^BUNDLE_ID=\"app\.alldots\.dev\"' ~/.bb/skills/alldots-roamrun/scripts/roamrun-build.sh`
   prints both lines. If it does not, do not run the build; tell the user.

   ```
   node deploy/preview/preview.mjs iteration --thread "$BB_THREAD_ID" > "$(git rev-parse --absolute-git-dir)/preview.json"
   ~/.bb/skills/alldots-roamrun/scripts/roamrun-build.sh --preview-json "$(git rev-parse --absolute-git-dir)/preview.json"
   ```

   Call the build with `dangerouslyDisableSandbox: true`, because signing the archive needs the Mac mini's keychain
   and the upload goes out over the network, both of which the sandbox blocks, and with a 600000 ms timeout; it takes
   5 to 10 minutes. A change
   that touches only the backend needs no build: tell the user the app already installed from this thread uses the new
   backend after step 2.
4. **Report** the version RoamRun lists (`0.1.0-T12-slug`), the iteration, the OTA page
   `https://megumethods-mac-mini.taile37a99.ts.net:41443/` and the preview URL. Say that the app starts on the preview
   by itself and signs the preview user in, and that the debug menu (five sign-ins with the e-mail `0000` on the form,
   or the debug button of the profile sheet) switches to another deployment and back.

## Facts

- **A RoamRun build is always the dev variant** (`app.alldots.dev`, "Alldots Dev"), never the production `app.alldots`;
  see `docs/adr/2026-12-30-mobile-roamrun-carries-only-the-dev-variant.md`. The build script generates the project with
  `TUIST_ALLDOTS_VARIANT=dev` and refuses to publish anything else (step 3 says how to confirm it). Change
  `~/.bb/skills/alldots-roamrun`, which is outside this repository, only when the user asks for it.
  Installing a preview build leaves the TestFlight app alone, and replaces the `ship-app dev` build on the phone, which
  shares the bundle id.
- The preview's data is its own: the database is created from the baseline migrations and the seed, so it holds one
  user and nothing real. Mail sync and AI calls are not configured in a preview.
- When the preview does not answer twice in a row, the app goes back to development and tells the user so.
- The Mini retires a thread's preview six hours after the thread was archived (an hourly launchd job,
  `preview.mjs gc`). `finish` leaves it running so the user can still try the branch after the merge. Do not `down` a
  preview unless the user asks.
- RoamRun lists the thread in the version and the build number counts up across all threads.
- A failure in `up` prints the log path under `~/Library/Application Support/alldots-preview/logs/`. Report it; do not
  work around a failing migration by hand.
