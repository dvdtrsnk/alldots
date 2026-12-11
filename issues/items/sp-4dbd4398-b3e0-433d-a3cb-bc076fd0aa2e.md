---
schemaVersion: 1
id: "sp-4dbd4398-b3e0-433d-a3cb-bc076fd0aa2e"
title: "[app-modules 13/21] Leave a disabled app module's problems and notifications out of what the person sees"
kind: "implementation"
state: "closed"
stateReason: "completed"
labels: ["spec:approved"]
parent: "sp-4db92567-573a-40be-b522-41df8fce620e"
assignees: []
milestone: null
createdAt: "2026-12-10T15:27:22.173Z"
updatedAt: "2026-12-11T03:53:37.093Z"
closedAt: "2026-12-11T03:53:37.093Z"
source: null
approval: {"specSha256":"726f443e010c11dbf047fcba35b608a85dad81013d9ee309fc63c760395d2a08","source":"repository","actor":"claude-delegated-by-david","at":"2026-12-10T15:32:53.660Z"}
resolution: {"pullRequests":[],"commit":"2f03f9f53b8774ce970e54e6e67495e6b521bc34","at":"2026-12-11T03:53:37.093Z"}
---
**Blocked by:** sp-e382563c-25b7-4f54-b97b-7ff037c91d52

## Context

sp-e382563c-25b7-4f54-b97b-7ff037c91d52 delivers `listClosedAppModuleDatabaseIds`. Semp status problems are read by people only: the status route,
the Overview `problemCount` (`readSempStatusSummary`) and the profile. The Library metadata automation raises problems
keyed per database with the failing item as their source (`library/libraryMetadataJob.ts`), and their titles are
rendered from item names. The same job creates `automation_error` notifications, and problems create `semp_problem`
notifications. Notifications carry `source_table` and `source_id` (`notifications` table) and are listed, counted and
pushed to the person (`notifications/`).

## Task

1. The active problems in the Semp status report (`semp/sempStatusReport.ts`) and their summary count leave out
   problems whose source item lies in a closed database.
2. Notifications of kind `automation_error` or `semp_problem` whose source resolves to an item of a closed database,
   or to a problem whose source item lies in one, are left out of the notification list and the unread count, and are
   not pushed while the app module is disabled.
3. Nothing is resolved, deleted or marked read: once the app module is enabled, the problems and notifications show as
   they are.

## Touches

- backend/packages/data/src/semp/sempStatusReport.ts
- backend/packages/data/src/notifications/notificationsStore.ts
- backend/packages/data/src/notifications/notificationFanoutJob.ts
- backend/packages/data/src/__tests__/appModulesProblems.test.ts (new)

## Scope

### In scope

- Problems and the two notification kinds that can name an item of a closed database.

### Out of scope

- `transcriptionFailed` problems specifically (they are covered by the same rule once Transcripts is an app module).
- Every other notification kind: none names an item of a Books, Movies/TV or Recipes database.

## Acceptance criteria

- With `books` disabled, a Library automation problem of a Book is absent from the Semp status report and from the
  Overview `problemCount`; with `books` enabled it is present again, unchanged.
- With `books` disabled, a new `automation_error` notification for a Book is not pushed and is absent from the list
  and the unread count; with `books` enabled it is listed as unread.
- Problems and notifications of open databases behave as before.
