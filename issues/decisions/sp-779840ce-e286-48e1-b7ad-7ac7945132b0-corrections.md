# Corrections to sp-779840ce-e286-48e1-b7ad-7ac7945132b0

## A person who becomes a viewer keeps the recording (2026-12-29, request 183)

**Question.** The record left out a take that runs when the person becomes a viewer of the shared project, because an
existing test fixes that it can only be thrown away. That loses the person's own work, as the loss of the project does.

**Rejected.**

- The take ends at the change of the role, as at a loss. There the screen closes; here it stays, and what is said after
  the change would be lost.
- The notice of a lost project is used. It says that the project was deleted or is not shared any more, which is not
  true here, and not where the recording is.

**Decision.** The recording is handed to the person's own place in the way of point 1, exactly once and with nothing of
the project, and the person is told where it is. The controller decided this; that a running take goes on until the
person stops it, and the text, are the desk's. No text for a loss says where a recording is, so there is a new one.

**Exact changes**

- Context: `````Two places lose what a person made. The controller decided that neither can be a limit.````` became
  `````Three places lose what a person made. The controller decided that none can be a limit.`````
- Context: `````(`MeetingState.refusedTask`).````` became
  `````(`MeetingState.refusedTask`).
3. The owner makes the person a viewer of the shared project while they record, or before the recording is uploaded. The recorder then ignores "stop" and "retry" (`RecorderAction.ignoredBy`), so the recording can only be thrown away.`````
- Task, step 1: `````- A recording in the person's own tenant is unchanged.````` became
  `````- A person who can only read the project any more (`SpaceAccess.readOnly`) keeps the recording in the same way. A take that runs or is paused goes on: pause, resume and stop work, and the role at the stop decides. What is stopped then, or was stopped before and is not uploaded, is handed over as after a loss: the note loses the space and the event. An upload on its way is not cut off; a success ends it, and anything else hands it over. Start and import stay ignored. A note of an earlier run whose space the server's list names with the person as a viewer is handed over at the start.
   - The person is told of this hand-over once, in an alert on the iPhone and the Mac with "OK" (`recorder.ownPlace`): "You can only read this project now. Your recording goes to your own Recordings.", in Czech "Tenhle projekt teď můžeš jen číst. Nahrávka se uloží do tvých Nahrávek." The recorder is idle then, and a "discard" after the hand-over, which the Mac sends when it lets go of a recorder (`TakeCenter.end`), deletes nothing that was handed over. A hand-over at a start of the app is not told.
   - A recording in the person's own tenant is unchanged.`````
- Touches: ``````RecorderViewModel.kt`, `RecorderTake.kt`,````` became
  ``````RecorderViewModel.kt`, `RecorderState.kt`, `RecorderTake.kt`,`````
- Touches: `````(the draft of a new task)````` became
  `````(the draft of a new task, the recorder's state and effects, the text in both catalogs)`````
- Out of scope: `````- A take that runs when the person becomes a viewer: it can only be thrown away, as its test fixes.
- A new word or notice: the loss of the project is told as today, and the recording stands in Recordings.````` became
  `````- Another word or notice than the one the Task names: the loss of the project is told as today, and the recording stands in Recordings.`````
- Acceptance criteria: `````x project lost while the screen is open, app dead before the loss is learned x````` became
  `````x project lost while the screen is open, app dead before the loss is learned, person made a viewer while the screen is open, app dead before that is learned x`````
- Acceptance criteria: `````- An upload that succeeded in the space, a take thrown away,````` became
  `````- The viewer's rows of the table: a take that runs or is paused is sent only after the stop, with what was recorded after the change of the role too, and to the project's event when the person may write again by then. An upload on its way that succeeds sends nothing to the personal tenant, and one refused with `403 space_read_only` one recording. The person is told exactly once with an open recorder, and a "discard" after the hand-over leaves the recording. In `SpaceRecordingsScreensTest`, `a take that a refused write made read-only is thrown away and never sent` becomes a test that it is handed over, and that one the person throws away themselves is not sent. A viewer's recorder still starts and imports nothing.
- An upload that succeeded in the space, a take thrown away,`````
- Task, step 1: `````one whose space the person still has, or whose shared project came back to them,````` became
  `````one whose space the person still has and may write in, or whose shared project came back to them,`````
- Out of scope: `````in a project the person still has: it is lost````` became
  `````in a project the person still has and may write in: it is lost`````

## The table when the app died, and bytes without a note (2026-12-30, request 184)

**Question.** The implementer asked for two changes of the criteria. The table crosses a running and a paused take with an
app that died, which *Out of scope* leaves out. And the criterion on the steps of the hand-over asks for one recording
also after "bytes written", while the code removed bytes that have no note.

**Rejected.** Bytes left without their note are removed and nothing is sent. In the first version of the code
(77469c9fb) `KeptRecordingFiles.add` writes the bytes and then the note, and `KeptRecordingFiles.list` deletes bytes
without a note at the next start. The only other copy is the recorder's temporary file, which no start of the app looks
for. So the recording of a take that was stopped would be lost, which is what this issue repairs.

**Decision.** The two rows are named as left out. The criterion on the steps keeps its words, and the code changes: the
note is written with the bytes or before them, so a start that finds the bytes knows everything the note says. How the
files are laid out is the implementer's. Decided by the controller on the condition that the desk checked in the code.

**Exact changes**

- Task, step 1: `````the device keeps it durably: the bytes, then a note with an id, the space, the event, the file name, the media type and `recordedAt`.````` became
  `````the device keeps it durably: the bytes and a note with an id, the space, the event, the file name, the media type and `recordedAt`. The bytes never lie there without what the note says: it is written with them or before them, so a start that finds the bytes after any step knows all of it and decides the take as every other one. A note whose bytes were never written is removed and nothing is sent.`````
- Acceptance criteria: `````x server reachable, not reachable until later. In each case````` became
  `````x server reachable, not reachable until later; a take that was running or paused when the app died is not a row (Out of scope). In each case`````

## Actor and model

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-29.

Actor of *The table when the app died, and bytes without a note*: the same, 2026-12-30.
