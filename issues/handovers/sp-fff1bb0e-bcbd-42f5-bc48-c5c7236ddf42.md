# Handover: a new task of a shared project belongs to who makes it

Repository-Issue: sp-fff1bb0e-bcbd-42f5-bc48-c5c7236ddf42

## Delivered behavior

- **Default assignee** `tasks/defaultAssignees.ts`, a pre-write transform of the Tasks module: a new task of a space
  without the key `assignees` gets one person. `[]` and `null` stay. The person is `requestedByUserId` of the writer
  when it is set, else the acting user of the write, except for a writer with `agentProjectItemId` (nobody). The
  process `taskSeries` gets no default.
- **`WriterIdentity.requestedByUserId`** (new, optional) is read by that transform. No caller sets it yet.
- **Sharing** `projectTransfer/assignMovedTasks.ts`: every live moved task, open or finished, is assigned to the
  given person by a direct write, with no notification. The share passes the project's owner.
- **The end of a membership** takes the person out of `assignees` of the open tasks of the space
  (`tasks/unassignFormerMember.ts`). Leaving and removal do it in their transaction, in the space's scope, and retry a
  deadlock. Account deletion and replay queue the `formerMemberUnassign` job for each ended membership.

## Notes for dependants

- **sp-e041f496** sets `requestedByUserId` at every place that builds the writer of a chat's run.
- **sp-929bcb78** calls `assignMovedTasks` with the person who moves a single item.

## Known limits

- A client of `/mcp` has no acting user and enters no space, so it makes no task there.
- No tool of a Semp chat writes into a space yet.
- A finished task in the trash, or one reopened after its assignee left, keeps the former member.
- A task of an Inbox card and of a mail conversation can be made in a space only by the owner today.
