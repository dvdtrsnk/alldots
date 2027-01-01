# Corrections of sp-1dfdf4a2-65d6-4a73-8a22-7b65e4fb0ebc

## A take the server is busy with does not wait an hour (2027-01-01, request 248)

**Question.** The record made every refused take but the named ones wait an hour. The thread that carries out the issue found a refusal that passes by itself: `409 recording_busy`. The server answers it when another transaction holds the row of the file, its transcript or the event, or the lock for linking the two (`recordRecordingIntake` in `recordingIntake.ts`). It does not wait for the lock, and it rolls the upload back. The same upload succeeds once the other transaction is over.

**Rejected.** *Waiting the hour*: the recording would come an hour late for a lock held for a moment. *Sending it again at once*: that could repeat without a pause while the lock is held.

**Decision.** By the controller on 2027-01-01; the owner was not asked. The take stays as it is and goes with the next round. Such a round comes with the signals the outbox has already: a take handed over, a window that starts, and a change of what the device keeps. An upload that was refused gives no such signal (`AuthenticatedApi.upload` tells the offline layer of a success only), so the answer starts no round by itself; a criterion holds that.

Exact changes:

- Task 5: ````` (`REFUSED_CAPTURE_WAIT`); the round goes on with the next take. ````` became ````` (`REFUSED_CAPTURE_WAIT`); the round goes on with the next take. One answered `409 recording_busy` stays too, but without that hour: another request holds the recording or its event for a moment, and the server stored nothing. It is sent again in the next round. The answer itself starts none, and the round under way goes on with the next take. `````
- Touches: ````` (the last answers a kind of failure only, and the outbox has to tell `401` and `recording_linked_elsewhere`) ````` became ````` (the last answers a kind of failure only, and the outbox has to tell `401`, `recording_linked_elsewhere` and `recording_busy`) `````
- Acceptance criteria: ````` - A take answered `413` is not sent again by the next signal, and the takes behind it are sent. ````` became ````` - A take answered `413` is not sent again by the next signal, and the takes behind it are sent.
- A take answered `409 recording_busy`, in the person's own tenant and in a shared project: the takes behind it are sent, and it is not sent again while no signal comes. The next signal sends it, without an hour having passed, and once the server took it, it goes from the device. `````

## Actor and model

Actor: `claude-delegated-by-david`, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: `claude-opus-5-6`. Date: 2027-01-01.
