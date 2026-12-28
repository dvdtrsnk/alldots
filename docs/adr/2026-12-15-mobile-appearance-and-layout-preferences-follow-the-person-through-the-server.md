---
status: accepted
date: 2026-12-15
area: [mobile]
supersedes: []
superseded-by: null
---

# Appearance and layout preferences follow the person through the server

## Context

The app kept five preferences in the device's user defaults only, read by the screens through `@AppStorage`: light,
dark or the system's appearance, the height of an hour of the day view, the height of a week of the month view and the
side and height the Semp bubble rests at. A second device, a reinstall or a new phone started from the defaults, while
every other setting of the person already lives on the server
([[2026-12-15-mobile-the-server-holds-the-wake-settings-codes-and-shortcut-triggers]]). The screens read these values
at once, while they draw, so they cannot wait for a request, and a pinch or a drag writes one many times a second.

## Decision

The server holds them per person (`GET` and `PATCH /api/app-preferences`), and the device's keys stay the copy the
screens read and write:

- **Where the decision is.** `AppPreferencesRules` and `AppPreferencesSync` in the shared layer decide which side wins;
  Swift copies values between the keys and Kotlin (`DefaultsAppPreferencesStorage`) and runs no rule of its own.
- **Which side wins.** The device remembers what it last agreed on with the server. A field the person changed since
  then is written, alone, so another device's change to a different field survives; every other field takes the
  server's value. A field changed while a call was under way stays shown and goes out with the next run. A failed call
  changes nothing and the next run tries again, so a change made offline reaches the server later.
- **When it runs.** With every reconcile of the process's notification owner (launch, foreground, a change of the kept
  data), and a short while after the last change of a preference key, so a pinch writes once. Signing out forgets the
  copy and the agreement, so the next person starts from their own server values.
- **What a size means.** A size or a position is in points of the device that wrote it, and a `null` one means the person
  never changed it. Each screen clamps what it reads to what its own geometry allows, so a value from a larger device
  never leaves the screen.

## Consequences

- The appearance, the zoom of the calendar views and the place of the bubble follow the person to every device.
- The first run of an installation that already has values in its keys writes them to the server, since the device has
  agreed on nothing yet.
- A preference that only one device's geometry can honour still travels; a device that cannot honour it clamps it.
- A new per-person preference that a screen reads while it draws uses the same copy and the same rules.
