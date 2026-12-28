# A late answer when another window signed out

Issue `sp-2bf707f8-b56e-4a29-81f9-1daffb18fcc5`, Task 2 and the criterion for `HttpAuthRepositoryTest`. Asked by its implementer. Looked up in the code at `c003e041e`.

## Question

The record drops the answer of a restore whose session is no longer the stored one: it "changes neither the status nor what the device keeps". What does a window do whose restore was waiting while another window signed out?

## Options considered

- *Drop the answer and do nothing else, as the record says.* Rejected: nothing else tells the waiting window. It would stay on `Restoring`, or keep showing the person of the session that ended, until the app starts again.
- *Let a refused answer sign the waiting window out, as today.* Rejected: it ends the stored session, which can be the one of the next sign-in. A failed or successful late answer would still leave the window with a session that ended.
- *One status for all windows.* Rejected here: it would also cover windows whose restore is not waiting, but it changes how the shared layer is made for each window. The defect does not need it.
- *The waiting window restores what is stored now.* Chosen.

## Decision

An answer that no longer counts is dropped. If the window's status is still the one it had while asking, the window restores again from what is stored: nothing stored is `SignedOut`, a new session is signed in to. A window that signed out itself has changed its status already and does nothing more.

## Reason

`HomeSDK` makes one `HttpAuthRepository` (`HomeSDK.kt`), `SharedScreenModelFactory` one `HomeSDK`, and every scene of the iPhone and iPad app one factory (`AppComposition`). So two windows on an iPad have two statuses over one stored session. Today a late `401` is what tells the waiting window of a sign-out in the other one. The rule of the record would have taken that away. The windows of the Mac app share one `HomeSDK` (`SharedScreenModelFactory.init(windowOf:)`), so they have one status and need nothing here.

Read in the code, not run. The implementer's branch has a test of it.

## Exact changes

Task 2, old:

> Otherwise it changes neither the status nor what the device keeps, and does not end another session either.

New:

> Otherwise it changes neither the status nor what the device keeps, and does not end another session either. Every scene of the iPhone and iPad app is a window with a status of its own over the one stored session. A window whose status the change did not touch, because another window signed out, then restores what is stored now.

Acceptance criteria, `HttpAuthRepositoryTest`, added at the end:

> A restore is waiting and another window, a second repository over the same storage, signs out, or signs out and in again: after each of the three answers the waiting window is `SignedOut`, or signed in to the new session, whether or not the device kept the person.

Decided by `claude-delegated-by-david`, model `claude-opus-5-6`, 2026-12-25.
