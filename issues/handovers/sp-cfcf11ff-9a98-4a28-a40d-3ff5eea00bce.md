# Handover: a shared project takes its mail along and brings it back

Repository-Issue: sp-cfcf11ff-9a98-4a28-a40d-3ff5eea00bce

## Delivered behavior

- The settle step `shareProjectMail` adds the threads of a shared project as their owner, through the add of
  sp-20cf1b6b (`projectTransfer/shareMail.ts`). `listProjectMailThreadIds` is the query a preview counts them with;
  the preview itself is sp-5ba81059's (`shared.mailThreads`).
- The move back returns the kept mail (`projectTransfer/returnMail.ts`): into the owner's own thread, or as mail
  without a mailbox. The refusal of a return for a space that holds kept mail is gone. Other members' links are
  deleted by the settle step `removeMemberMailLinks`.
- Mail without a mailbox (`mail/mailboxlessThreads.ts`) is shown at its project, in search and related lists only,
  goes to the trash when it leaves its last project and is purged with its last project.
- `docs/architecture/domain-mail-and-inbox.md` (*Mail of a shared project*) states the behaviour.

## Notes for dependants

- A screen that lists mail must treat a thread without a mailbox as unanswerable: it has no account, folder or flags.
- `testSupport/projectMailFixtures.ts` builds a shared project with mail.

## Known limits

- A body still missing at the return comes with its snippet; a personal mailbox-less message stores no reason, so a
  content read answers `mailboxUnavailable`. A repeated prepare of a return asks for missing bodies again.
- A thread gets one `Threads.project` edge. Further projects of the set are not linked back and are counted as
  unrestored pointers.
- A message of the owner's own thread that was erased for good while the thread survives comes back from the copy.
- A message moved to the owner without a mailbox and later synced again from a provider is shown twice. So is a
  message that is also in another thread of the owner.
- A conversation a member added whose copy is not filled yet at the return arrives as an empty thread.
- A thread of the owner that the settle step skips, because the space already has a source of it from a member's add of
  the same conversation, stays separate: the return brings the owner's thread and a copy without a mailbox.
- A message the owner took out of the space while a member's addition of it remains comes back as a separate copy.
