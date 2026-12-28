---
status: accepted
date: 2026-12-15
area: [mobile]
supersedes: []
superseded-by: null
---

# The server holds the wake settings, the wake codes and the shortcut triggers

## Context

[[2026-11-26-wake-missions-ring-until-a-code-is-scanned]] kept the wake settings (the switch that makes the alarm need a
code, and the codes themselves) in the device's user defaults, and the Sleep feature kept the Shortcuts triggers and the
Sleep Focus switch in a store of its own. A person who signed in on a second device, or on a new one, found none of
them, and a reinstall lost the codes that stop their alarm. Every other sleep setting is already held by the server
(`sleepSettings`, `sleepNights`) and read through the offline layer, so these were the only per-person settings of the
plan that lived on one device alone.

## Decision

The server is the only place these settings are written first, and the device holds a copy only where it must work
without the server.

- **`sleepSettings` carries them.** `wakeRequiresCode`, `turnsOffSleepFocus`, `wakeCodes` and `shortcutTriggers` are
  properties of the sleep settings item, validated at the backend's write hook; the triggers a person skipped for one
  night are `skippedTriggerIds` of that night's exception. They are written through the generic item endpoint, so the
  offline layer queues a write that cannot be sent and the rest of the app sees it as a change of kept data.
- **One shared write path.** The sleep ViewModel replaces the triggers (`SleepAction.Triggers`) and the wake settings
  ViewModel changes the switch and the codes. Each shows the change at once, writes it, and rolls back to what it held
  when the server refuses it (`WakeSettingsFailure.SAVE_FAILED`). The Apple sheets edit the list the shared state holds
  and send the whole new list, and no Swift type decides what a valid trigger or code is (`SleepTriggerRules`,
  `WakeCodes`).
- **The device copy is a mirror, not a store.** `SleepAlarmSync` replaces `WakeStorage` with the wake settings of the
  plan it just read, before it decides which alarms to ring, so the watch alarms and the guard of a window work from
  the server's codes. `AppNotifications` copies `turnsOffSleepFocus` into `SleepModeOff` on each reconcile, because the
  alarm's Stop button runs outside the app and can read nothing else, and it registers the Shortcuts notifications from
  the plan's triggers. Nothing writes to either copy except those two readers of the server. What stays on the device
  alone is state of the device: the AlarmKit ledger, the missions' alarm identifiers, the session, the device and push
  subscription identifiers and the chosen server.
- **An offline device rings by what it last read.** With no network and no earlier read the alarms are the ones the
  device already holds, which `SleepAlarmSync` leaves untouched when the plan cannot be read.

## Consequences

- Wake codes and triggers follow the person to another device and survive a reinstall.
- Changing a trigger or a code while offline queues the write; until it is sent the other devices keep the old one.
- A code that was stored only on a device before this decision is not carried over: the backend assumes a fresh
  database, and the person adds the codes again.
- A refused write shows the previous state again with the failure, instead of keeping a change the server never took.
- A new per-person setting that today uses `@AppStorage` or a user defaults key needs the same decision: server first,
  a device mirror only where the app must act without the server.
