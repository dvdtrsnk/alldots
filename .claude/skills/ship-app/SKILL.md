---
name: ship-app
description: Build the Alldots iOS app or the Mac app from a committed ref in its production variant and upload it to TestFlight (App Store Connect), or in its dev variant (the app against api-dev.alldots.app, not a thread's preview) and publish it over RoamRun OTA (iOS) or as a signed zip (Mac), with one script. Use when the user asks to send, ship, upload or publish the app to TestFlight or the App Store, as a prod build, or asks explicitly for the dev build, or invokes /ship-app. Trying a branch's work on the phone is the `preview` skill, not this one.
---

# Ship the app: prod and mac to TestFlight, dev to RoamRun, mac-dev as a zip

The difference from the `preview` skill is the backend the build talks to. `preview` publishes a build against the
thread's own preview backend, to try the branch's work. `ship-app dev` publishes the dev-variant app against the
shared `api-dev.alldots.app`, only when the user asks for that build or runs `/ship-app`. `ship-app prod` is the only way
the production build reaches TestFlight, and `ship-app mac` does the same for the Mac app. `ship-app mac-dev` makes the dev variant of the Mac app.

The iPhone app and the Mac app are each built in two variants from the same sources. The variant is chosen when the project is generated
(`TUIST_ALLDOTS_VARIANT=dev tuist generate` in `mobile/apple/`; anything else is production). The decision is
`docs/adr/2026-12-28-mobile-the-iphone-and-mac-apps-have-a-production-and-a-dev-variant.md`:

| | prod | dev |
|---|---|---|
| bundle id | `app.alldots` | `app.alldots.dev` |
| name, icon | Alldots, `AppIcon.icon` (Icon Composer) | Alldots Dev, `AppIconDev` (light mark; a set of `Assets.xcassets`, on the Mac an `.icon`) |
| backend a fresh install signs in to | `api.alldots.app` | `api-dev.alldots.app` |
| debug menu | hidden until the version label at the bottom of the profile sheet is tapped 7 times (on the Mac: the version in Settings, About), then kept shown (a preview build shows it too) | always shown |
| distribution | TestFlight (App Store Connect) | iPhone: RoamRun OTA, Ad Hoc profile; Mac: a signed zip |

Both live side by side on one phone and on one Mac, each with its own data and sign-in. The backend can still be switched in either build with the sign-in form's debug
code (`0000` as the e-mail, then five sign-ins in a row; `DebugMenuGesture` counts five). The variant reaches the app through `AlldotsVariant` and
`AlldotsDefaultServerEnvironment` of its Info.plist (`BuildVariant`, `DebugMenuAccess`,
`DefaultsServerEnvironmentStorage`); the manifests are
`mobile/apple/Tuist/ProjectDescriptionHelpers/ProjectConfiguration.swift` (`AppVariant`) and
`mobile/apple/Projects/App/Project.swift` and `mobile/apple/Projects/MacApp/Project.swift`, and the icons are in their
`Resources/` (the production icon of both is in `mobile/apple/Projects/App/Resources/`).

RoamRun carries only the dev variant: never publish a production build with `roamrun ota`
(`docs/adr/2026-12-30-mobile-roamrun-carries-only-the-dev-variant.md`).

## Run it

A request that names no platform means the iPhone app (`prod` or `dev`). Run `mac` or `mac-dev` only when the user names
the Mac, so that no build is uploaded that nobody asked for.

Commit first: the script builds `--ref` (default `HEAD`) in a temporary detached worktree, so uncommitted changes
are not in the build and nothing in your worktree changes.

An upload to TestFlight is a production release: run it only on the owner's explicit instruction. Trials belong in the
`dev` build or a preview.

```
.claude/skills/ship-app/scripts/ship-app.sh prod   # archive, verify, upload to TestFlight
.claude/skills/ship-app/scripts/ship-app.sh dev    # archive, verify, roamrun ota
.claude/skills/ship-app/scripts/ship-app.sh mac    # the Mac app: archive, verify, upload to TestFlight
.claude/skills/ship-app/scripts/ship-app.sh mac-dev  # the Mac app: archive, verify, signed zip in the thread storage
```

Options: `--ref <git-ref>`, `--build <n>`, `--repo <path>`, `--dry-run` (stop after the project is generated),
`--no-upload` (prod and mac: export the `.ipa` or `.pkg` and stop). Call it with the sandbox disabled, because
archiving and provisioning need the network and the Xcode account, and run it in the background until its last line: a
run takes 5 to 15 minutes, longer than the 10 minutes a foreground command may take, and one cut off during the upload
does not tell whether the build arrived. A step prints PASS or stops the run with a message, and a failed command also
prints the last 40 lines of its log; a finished run ends with a line starting `DONE`, and a `--dry-run` with `dry run: stopping before the archive`.

Build numbers: prod, mac and mac-dev use the minutes since 2026-01-01 UTC (it must fit a 32-bit Int, because Gradle reads the same number as versionCode), so every upload is above the previous one without asking App
Store Connect; dev uses RoamRun's highest build for `app.alldots.dev` plus one. The version bump and the signing
settings (`CODE_SIGN_STYLE Automatic`, team `Z9RF348FQB`) exist only in the temporary worktree; do not commit them.

The script checks the archive before it exports: bundle id, build, variant, display name, and default backend; for the
Mac app also the sandbox, the export compliance key, the microphone text, the arm64 architecture and the icon.
A mismatch stops the run. The iOS archive's `aps-environment` is development; the export re-signs it as production.

## One-time setup for TestFlight

1. The app record must exist in App Store Connect (My Apps, +, New App): platform iOS and macOS, bundle id `app.alldots`
   (register it under team `Z9RF348FQB` if it is missing), any SKU. Without the record the upload fails with
   "Cannot determine the Apple ID".
2. Xcode (Settings, Accounts) must be signed in to the account of team `Z9RF348FQB`; the script uses that session
   for signing and for the upload, so no API key is stored. Ask the user to sign in; never type credentials.
3. In App Store Connect, TestFlight, add the user as an internal tester. A build shows up there after processing,
   usually 5 to 30 minutes after the `DONE` line. Export compliance is answered by `ITSAppUsesNonExemptEncryption`
   in the Info.plist, so there is no prompt.

## When it fails

- `archive` with "Failed Registering Bundle Identifier" or missing capabilities: wrong team, or Xcode lost its Apple
  account. The dev bundle id registers itself on the first run, with Sign in with Apple, Associated Domains and push.
- `export` with "No Accounts" or an upload error about the app: the Xcode account or the missing app record above.
- `export` with "Copy failed": Xcode runs `rsync --extended-attributes`, which a Homebrew `rsync` earlier on PATH
  rejects; the script puts `/usr/bin` first for the export, so keep that.
- Validation errors about the icon: the production icon is the Icon Composer file
  `mobile/apple/Projects/App/Resources/AppIcon.icon`;
  the dev icon is `AppIconDev` in `mobile/apple/Projects/App/Resources/Assets.xcassets` (1024 px, opaque, no alpha), on the Mac
  `mobile/apple/Projects/MacApp/Resources/AppIconDev.icon` with the same picture.
- `publish to RoamRun` with "OTA page answers ...": the script does not restart RoamRun, because that app is shared
  with the other threads' previews. Tell the user the OTA page is down and ask before you restart it.
- An anchor not found in `version and signing`: the project files changed shape; update the regex in the script,
  then rerun with `--dry-run`.
- `tuist install` asking for a version: the `tuist` on PATH is the old tuistenv wrapper; the script already uses
  `~/.tuist/Versions/<pinned>/tuist`, so run that binary yourself when generating by hand.

## Known limits of the dev build

- `mac-dev` is signed with the team's development certificate, without a provisioning profile and not notarized, so it
  runs on any Apple silicon Mac with the app's minimum macOS, but without Sign in with Apple and universal links. A Mac
  that downloaded it asks for "Open Anyway" in System Settings, Privacy & Security, the first time.

- The bundled App blocking and sleep shortcuts name `app.alldots`, so in the dev build they act on the production app.

- On the iPhone, universal links (`applinks:alldots.app`) and Sign in with Apple only fully work for `app.alldots`; the
  dev build has the entitlements, but alldots.app's association file names the production app.
- Push notifications for the dev build need the dev backend to send to the topic `app.alldots.dev`.

## Afterwards

Tell the user the variant, the build number, the commit and, for dev, the OTA link
`https://megumethods-mac-mini.taile37a99.ts.net:41443/`; for prod and mac say the build appears in TestFlight
after processing; for mac-dev, the link of the zip.
