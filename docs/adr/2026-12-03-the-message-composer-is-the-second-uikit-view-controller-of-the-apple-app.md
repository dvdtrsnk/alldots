---
status: accepted
date: 2026-12-03
area: [mobile]
supersedes: []
superseded-by: null
---

# The message composer is the second UIKit view controller of the Apple app

## Context

The Apple event sheet invites People to an Event. Invitations go to e-mail addresses, through the Event's provider
or from one of the person's mailboxes ([[2026-12-03-attendees-of-a-synced-event-are-changed-through-its-provider]]).
A person in People without an e-mail address, or a typed phone number that no person has, cannot be invited that
way; the invitee picker offers to send them the Event in Messages instead, as the iOS Calendar sends an iCloud
invitation by phone number.

The system's message composer is `MFMessageComposeViewController` of MessageUI, a UIKit view controller. SwiftUI has
no view for it. The one UIKit view controller the app presents so far is the document scanner, whose decision says
that another one needs its own
([[2026-11-27-the-document-scanner-is-the-one-uikit-view-controller-of-the-apple-app]]).

The Event has no link the app could send: no deep link, share URL or web route for an Event exists, and the Event's
`url` property is set by the person and not read by the apps.

Rejected:

- An `sms:` URL opened with `openURL`. It leaves the app, its body parameter is not documented, and on a Mac it opens
  Messages without the text.
- `ShareLink` with the text. It sends the text, but through any app the person picks rather than Messages to the
  number the row shows, and the recipient is not filled in.

## Decision

- **The second exception.** One `UIViewControllerRepresentable`, `MessageComposer` in DesignSystem
  (`mobile/apple/Modules/Core/DesignSystem/Sources/MessageComposer.swift`), wraps `MFMessageComposeViewController`.
  The file is wrapped whole in `#if os(iOS)`, reaches UIKit through `import SwiftUI` (no `import UIKit`), and is the
  only file that imports `MessageUI`, which is added to `apple.systemModules`. It opens with the recipients and the
  text filled in and reports that it ended, sent or cancelled. No other UIKit view controller is presented by the app;
  another one needs its own decision.
- **Only where messages can be sent.** `MessageDraft.canSend` (DesignSystem) is `MFMessageComposeViewController
  .canSendText()` on iOS and false on macOS; the picker offers "Send Link in Messages" only when it is true, so neither
  the Mac nor the simulator shows it. `messageComposer(draft:)` shows the composer as a sheet on iOS and nothing on
  macOS.
- **The text is the Event, not a link.** With no link to the Event, the message says `Invitation: <title>`, the day
  and time and the place. Sending a message invites no one: the Event's attendees do not change and the app does not
  track it.

## Consequences

- The app depends on a second UIKit view controller in one file; if SwiftUI gains a message composer, that file is
  the one to replace.
- The composer runs only on a device that can send messages. Tests cover the message's text and when the action is
  offered; the composer itself is verified only on a device.
- A recipient of the message does not see the Event in their calendar and does not answer it. Once an Event has a
  link that someone outside the account can open, the message carries it.
