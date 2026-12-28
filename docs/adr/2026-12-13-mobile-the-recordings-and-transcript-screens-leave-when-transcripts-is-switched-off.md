---
status: accepted
date: 2026-12-13
area: [mobile]
supersedes: []
superseded-by: null
---

# The Recordings list and the Transcript leave when Transcripts is switched off

## Context

[[2026-12-12-mobile-screens-of-an-app-module-leave-when-it-is-switched-off]] makes a collection, an item, the page of an
item and the profile finish when the window reports the app module they show off, and
[[2026-12-12-mobile-a-screen-that-hides-the-entry-points-of-an-app-module-follows-the-enabled-list]] hides the ways into
Transcripts. Neither names the two screens that are made of nothing but Transcripts: the list of recordings and the
transcript of one. Both stay on the stack when the switch arrives while they are open (a frame from another device or
the web, or the window's own switch made from the profile sheet of another tab). The list keeps its rows, which the
server no longer answers for, and polls for a recording in process against that answer for as long as it stays; a stale
row opens a transcript that fails with not found, an action on an open transcript ends in a refused write, and the
recorder of the list offers a take whose upload is refused.

## Decision

- **Both screens finish like a collection.** `RecordingsViewModel` and `TranscriptViewModel` take the app modules the
  window reports as off (`AuthenticatedApi.switchedOffAppModules`) and call `finishWhenSwitchedOff` for
  `AppModuleKey.TRANSCRIPTS`, with the same rules as the collection: the app module is theirs while they show data, so a
  screen that opened while Transcripts was already off keeps the failure of its read; a read that answers after the
  report finishes the screen with data while the app module is reported off and with not found when it went off after
  the screen opened; the state goes back to its start, one `Close` is sent, and the ViewModel closes, so the poll, the
  reads, the actions and the player stop. The recorder, which a ViewModel that ended on its own would drop, is not given
  the report.
- **A take in hand keeps the Recordings screen.** The Apple screen leaves on `Close` only while its recorder holds no
  take, no file on its way and no file that failed to upload (`RecorderState.holdsATake`), the rule the page of an event
  already follows. It shows the empty list and its recorder until the take ends or is discarded, and then leaves. The
  last state of the ViewModel is an empty list and not a loading state, so a screen that stays does not spin.
- **The covered-screen rules are the ones that exist.** Both screens observe and dismiss with
  `observing(leavingWhen:)` and take the state of their model when they appear, so a Recordings screen under a Transcript
  leaves once the Transcript has left and it is revealed.

## Alternatives considered

- **Follow `enabledAppModules` and show an empty state.** The screen would stay as a dead end that the person has to back
  out of, both states and both bridges would carry a flag, the list would read again when the flag turns on, and the
  Transcript would need its own reset and its own release of the player. The screens of the other app modules leave, and
  these are made of the data that went.
- **Refuse the push in the router.** A stack removes only its last entry, and the only way into the list is a row that
  is already hidden while the app module is off.
- **Let the screen leave with a take in hand.** Leaving ends and drops the take, which an accepted decision keeps.

## Consequences

- A Recordings screen that is kept by a take shows an empty list, which is the state of the app module that is closed and
  not a claim that nothing was recorded.
- A transcript opened while Transcripts is off, and not on since, shows its not-found failure with Retry, as a collection
  does.
- Android has no such screen. One added there collects `Close` and closes its entry.
