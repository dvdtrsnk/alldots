---
status: accepted
date: 2026-12-18
area: [mobile]
supersedes: []
superseded-by: null
---

# App blocking pauses an app through a Shortcuts automation that opens Alldots first

## Context

The owner wants a pause before the apps that distract him: when he opens one, Alldots comes up on a page of his choice, a
thin countdown runs, and only afterwards, or by a quiet skip, he goes on to the app. Staying in Alldots is the default
and costs nothing; every pause and whether it was resisted is counted. The settings (landing page, wait) and the records
live on the server like the rest of the data, and nothing about it is stored on the device.

iOS offers two ways to stand between a person and another app:

- **Screen Time (FamilyControls, ManagedSettings, DeviceActivity).** It needs the Family Controls entitlement, which for
  distribution is granted by Apple on request, the apps are opaque tokens the app can show but not read, and the shield
  that covers a blocked app is a system screen that cannot open the app it shields, so "go on anyway" is not possible
  from it.
- **A personal automation of the Shortcuts app** ("App", "Is Opened", "Run Immediately") whose action is an App Intent of
  Alldots. It needs no entitlement, and the person chooses the apps.

Rejected: Screen Time for the reasons above; a Focus filter, which runs when a Focus changes, not when an app opens; a
Safari or network filter, which sees no app.

## Decision

- **The automation passes the app that opened.** The Shortcuts action "Get Current App" returns the name of the app that
  started the automation, in the phone's language (the home-screen name: "Fotky", "Pošta", "Akcie"; a third-party app
  usually its short brand name). The shipped automation is "App is opened" with no app chosen, "Get Current App" and
  Alldots' `PauseCurrentAppIntent(appName: String?)`, so one automation serves every app the person picks and the name is
  never typed. `PauseBeforeAppIntent(appName, appLink)` stays as the manual mechanism for an app the catalog does not hold.
- **Two intents per action, as `docs/adr/2026-11-28-a-capture-intent-runs-in-the-background-and-opens-the-app-only-through-a-second-intent.md`
  has it.** `PauseBeforeAppIntent` is the discoverable action: `supportedModes = .background`, a required `appName` and an
  optional `appLink` (the URL that opens the app, such as its URL scheme). It answers with nothing to open while the App
  blocking app module is off or the grace window is open, and otherwise with `.result(opensIntent:dialog:)` for
  `ShowAppPauseIntent` (`.foreground(.immediate)`, `isDiscoverable = false`), which shows the pause. Shortcuts then offers
  no "Open When Run" choice. `PauseCurrentAppIntent` has the same shape with an optional `appName`: no name (nil, empty or
  blanks) ends the Shortcut with a short answer and records nothing; a name in the catalog answers `ShowAppPauseIntent`
  carrying the name and the app's links; a name not in it answers `ShowUnknownAppIntent`, a second foreground,
  non-discoverable intent that asks the process's `UnknownAppPresenter` for the screen below. The module-enabled check and
  the grace apply to unknown apps too, and the grace is asked first, so a run inside it costs no request.
- **The catalog.** `Resources/AppBlockingCatalog.json` (`{"version": 1, "apps": [{id, names, scheme, link}]}`, about 750 apps
  and 100 KB) is bundled with the app and read once by `AppBlockingCatalog`; it is the only data the device holds for this
  feature, and settings stay on the server. `mobile/scripts/app-blocking-catalog/build.mjs` generates it from the home-screen
  names of the iOS runtime's localizations (Apple's own apps, in every language of iOS), the App Store names of each
  third-party app in each storefront, and researched brand names with a scheme and a universal link, each source entry
  carrying a confidence (`high`, `medium`, `low`, `none`) and its evidence; a scheme of confidence `none` is left out and a
  name two apps share points at neither unless it is the brand name of exactly one. The lookup key is the same
  normalisation on both sides (`normalize` in the generator, `AppBlockingCatalog.normalize` on the device): decompose
  (NFD), drop every combining mark, lower-case independent of locale, keep only characters whose general category is a letter
  or a number. A name is an exact match on that key and nothing else: a fuzzy match would open the wrong app.
- **Opening order.** An app of the catalog carries up to two links, the URL scheme first and the https universal link
  second. When the person goes on, the strip hands them to `AppLinkOpening`, which gives each to `openURL` in turn and
  tries the next only when the system reports the previous one refused; when both are refused, or there is none to try, the
  person stays in Alldots. A manual pause has the one link it was given, or none, when the Shortcut's own next action opens
  the app. An app the catalog holds with neither link still pauses: the strip's line stays disabled during the wait and, after it, reads
  "Done" and closes the strip, and the person returns through the app switcher; `ShowAppPauseIntent` ends at once for it.
- **The unknown app screen.** `UnknownAppPresentation` shows `UnknownAppScreen` as a sheet from the first active scene that
  claims `UnknownAppPresenter`, closing what is presented first. It names the app as the phone reported it (selectable, so
  the person types exactly that), gives the three manual steps (create "When an app is opened", choose the app and turn on
  Run Immediately; add "Pause before opening an app"; type the name and the link into its two fields) and offers "Add
  shortcut" (the manual file), "Open Shortcuts" and "Close". Closing leaves the person in Alldots.
- **Shipped shortcut files.** `mobile/scripts/app-blocking-shortcuts/generate.py` writes two files signed with `shortcuts sign
  --mode anyone`, committed under the app's `Resources/Shortcuts/`: `AppBlockingAutomatic.shortcut` (the trigger
  `WFAppInFocusTrigger` with `WFAppState: opened` and no apps, "Get Current App" and `PauseCurrentAppIntent`) and
  `AppBlockingManual.shortcut` (the same trigger, a bilingual comment and `PauseBeforeAppIntent` with empty fields). The
  settings page of App blocking offers both ("Add shortcut", "Add manual shortcut") and the number of recognised apps;
  the file is handed to Shortcuts by `ShortcutImporter`, which now lives in DesignSystem with the Sleep feature's use of it.
  The files carry neither the apps nor the switch "Run Immediately", so the copy tells the person to choose the apps and
  turn it on. The Account feature does not see the app's bundle, so the app injects the file and the count into
  `AccountScreenFactory.appBlockingSettings`; no settings or state of the shared layer changed.
- **The headless SDK.** An intent may run in a process the system started for it, with no scene. `PauseBeforeAppIntent` and
  the presenter call `SharedAppBlockingPauses`, which builds a `HomeSDK` of its own over the Keychain session of the
  windows ([[2026-11-27-apple-system-entry-points-run-in-the-app-over-a-headless-sdk]]) and uses only its `appBlocking`
  calls (`isEnabled`, `pauseSettings`, `startPause`, `endPause`, `wasOpenedRecently`), which answer a value and never throw. Unlike the Inbox
  capture SDK it reads no offline data and keeps nothing; a person who is signed out has no module on, so the intent answers
  at once. When the server cannot be reached (no network, a server error) the module counts as on and the pause runs
  with the default settings, is not recorded and skips nothing, so that a phone without internet is still paused; the
  settings live on the server only, so the person's own wait and skip choice apply again once it is reached.
- **The session.** `AppPausePresenter` (one per process, as `ScanPresenter` is) holds the running session: the app's name
  and how it opens, the wait and landing page read from the server when the pause begins, and the id of the pause the server
  recorded. The first active scene that claims it closes what is presented over the window, selects the landing tab and
  shows `PauseStrip` between the sync banner and the tabs; the countdown starts at the claim, so the wait the server
  records is the wait the person saw. A session no scene claims within 30 seconds ends as resisted. `PauseTimer` is a pure
  value of a start and a duration read at a time the caller passes, so its tests need no device.
- **The strip.** One line of text, no taller than that line plus a few points: "Continue to <app>" ("Continue" when the
  person's own Shortcut opens the app, "Done" once the wait is over for an app nothing can open), over a flat full-width background that
  is the loader, an accent fill growing from the leading edge with no inset (under the status bar too, when no banner of the
  sync status is above the strip; the line itself stays below the safe area), with the line drawn a second time in the colour for the
  accent over the filled part so it reads on both. The setting `allowSkip` (default on) decides whether the line is
  enabled, tappable, during the wait; off, it is disabled until the wait is over, so the way on to the app stays shut for
  the length of the wait. When the wait ends the line is enabled with a short swell (colour change only under Reduce
  Motion) and a success haptic; the remaining seconds are in its accessibility value. A quiet close button at the trailing
  end is the only other control, and swiping the strip up does the same; there is
  no "No" button. The part the wait has not filled is the slice of the header glass of the diary and the calendar at the strip's place on the screen. The banners of the scene, this strip and the sync status, are one `TopBanner`: header glass over the paper
  ending in the diary's divider, in every state. It comes down from the top and goes back up in one ease-in-out
  animation, and the screen below takes the space it leaves, or gives it back, in step. A swipe up drags it one to one;
  released before half of its height it goes back, past half it leaves and is dismissed with the fold haptic, a soft
  tap marking the half. The close button leaves the same way. Only the pause strip and refused changes can be swiped
  away, not the offline line. Staying ends the pause as resisted: the close button, or the
  strip fading away a few seconds after the wait. It sits above the tabs and pushes them down rather than floating,
  because a floating strip covers the navigation bar of the tab, and it is hidden while the wake guard covers the
  window.
- **Going on.** Opening, early or after the wait, records the pause as opened with the seconds actually waited, opens the
  grace window, and only then opens the app with the environment's `openURL` on its links, in the order above. A pause without a link has
  nothing for Alldots to open: its button reads "Continue" and records the pause as opened, and `ShowAppPauseIntent` ends
  so that the Shortcut's own next action ("Open App") runs. That intent therefore waits for the pause and throws when the
  person stayed, which stops the Shortcut instead of letting its next action open the app. The recording is sent under
  `BackgroundActivity`, because opening the other app moves Alldots to the background.
- **The grace window.** Opening the app re-triggers the automation, so for 8 seconds after a pause let the person through
  to an app the next run for that same app answers without opening anything, and that run uses the window up: opening the
  app again afterwards, and any other app, pauses. The window is memory of the process (`PauseGrace`, over an
  injectable clock) and is stored nowhere: the owner wants nothing kept on the device, and a process that ended forgets it,
  at worst pausing once more.
- **The return window.** Letting the person through to an app can also be remembered for minutes rather than seconds: the
  server setting `returnMinutes` (0 is off and the default, the choices are `AppBlockingRules.returnChoices`, the bound
  720) makes opening that app again within that time skip the pause, for the catalog action and the manual one alike. It
  is checked on the server (`AppBlockingSDK.wasOpenedRecently(appKey)`), not in memory, because the background process
  that runs the intent starts fresh and Alldots is ended by the system, so the 8 second grace cannot hold minutes. A pause
  is kept under the app key (the bundle id of the catalog app, otherwise `AppBlockingCatalog.normalize(name)`), and the
  server stamps the moment a pause first ends as opened. The recency compares that stamp with the device clock, so a stamp
  up to 2 minutes ahead of the device is tolerated and a later one is not; a check that cannot be made answers false and
  shows the pause. A run asks the grace first (free), then the module check, then the return window, which reads the
  settings and, only while the window is on, the recent pauses. An app the catalog lacks is not recorded by the catalog
  action, so it has no return window there. Settings show it as the picker "Return to an app" next to the wait.
- **Where the settings are.** The Account feature's page `AppBlockingSettingsScreen` (the landing page, the wait, the
  return window, "Allow skipping the wait", the shortcut section and the statistics), pushed from a row of the Overview (`OverviewTarget.AppBlocking`, shown while the module is on). The module's row on the
  Modules page routes there too: tapping it anywhere but its switch closes the profile sheet, shows the Overview and pushes the page, with no
  row or indicator of its own for the settings.
  The row opens the page only while the module is on in the list the switches show (`AppModulesSettingsState.appBlockingEnabled`); the page ends when the module is switched off.

## Consequences

- Alldots cannot stop an app from opening; the automation is what runs, and the person can turn it off or delete it in
  Shortcuts. The pause is a nudge the person sets up for himself, not a lock.
- The person adds the automation once and picks its apps in Shortcuts; an app the catalog does not know needs one more,
  manual automation. The catalog is data and is regenerated by the script; its schemes of confidence `low` or `medium` may
  not open the app, in which case the universal link is tried and then the person stays.
- Opening the universal link of an app that is not installed opens its website in the browser, because the system accepts
  the link; only a scheme that no app handles is reported as refused.
- Confirmed only on a device, not in the build or the tests: that the system runs `ShowAppPauseIntent` through `opensIntent`
  from an automation while another app is in front; how long it takes from opening the app to the strip, and whether the
  target app is on screen for a moment before Alldots takes over; that a run with "Run Immediately" shows no prompt; that
  the system answers `PauseStayed` by stopping the Shortcut; and that the dialogs of the two intents show as short banners
  rather than blocking the run.
- Not verified on a device either: that the imported automation arrives with the trigger "App is opened" and no apps, that
  Shortcuts asks to add it and that the person can then choose the apps and "Run Immediately" (the trigger keys come from
  Shortcuts' own tool database, not from a file Shortcuts exported); that "Get Current App" returns the names the catalog
  expects in the automation's context and that the imported action's parameters bind (`appName` to the action's output); that
  the system reports a refused URL scheme through `openURL`'s completion and the order scheme, link, stay holds; and that the
  sheet of the unknown app screen appears over whatever the window shows.
- Whether opening the app by its link while Alldots is in the foreground starts the automation again is the premise of
  the grace window; if the system does not, the window only ever skips a pause that would not have run.
- A pause is started on the server as resisted with no seconds waited, and its end is sent when the process lives to send
  it. If the system ends Alldots first, the statistics hold the pause as resisted at zero seconds, also when the person
  went on to the app.
- A session that outlives its scene (a window closed under the strip) still ends by its own clock.
