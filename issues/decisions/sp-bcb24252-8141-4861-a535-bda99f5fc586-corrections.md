# Corrections to sp-bcb24252-8141-4861-a535-bda99f5fc586

## 1. The answer on copies in a list, and the test of a lost root (request 179)

**Question.** The implementer found two points that could not be carried out as written. Task 2 lets a list whose targets
are named by the shared projects and the answer on copies send no request more than today, but a list of all events, tasks
or transcripts reads no answer on copies today. And a test of `SharedMergeEdgeTest.kt`, which *Touches* did not name,
scripts a lost root as a listed shared project, which Task 2 names without a read.

**Rejected.**

- Every list asks for the answer on copies. A list of events, tasks or transcripts would send a request more than today.
- A listed shared project is read before it names a target. Every list with a link to a shared root would send more requests.

**Decision.** To name targets, a page and the answer of a write ask for the answer on copies; a list takes the one
already read, and only the four kinds that have copies ask for it. A narrowed or related list of any kind reads the
copies already, to leave them out or to follow them, and goes on doing so. What a list of another kind then lacks is a known limit. The test leaves the
space of the lost root out of the shared projects, which is what a lost access means. Decided by the controller.

**Exact changes**

- Touches: ``````MergedCollectionWritesTest.kt`, `ScriptedTenants.kt`````` became
  ``````MergedCollectionWritesTest.kt`, `SharedMergeEdgeTest.kt`, `ScriptedTenants.kt``````
- Task, step 2: `````and none where that answer does not name it.````` became
  `````and none where that answer does not name it. To name targets, a page and the answer of a write ask for the answer on copies, and a list takes the one already read; where none was read, only a list of people, companies, files or health records asks for it, and only for a target that is no shared root. What a list reads of the copies to leave them out or to follow them stays as it is.`````
- Out of scope: `````- How long the answer on copies is kept.````` became
  `````- How long the answer on copies is kept.
- A known limit: in a list of another kind, such as events, tasks or transcripts, until an answer on copies is read, a subproject is named from its space, and neither it nor a shared root has a color.`````
- Acceptance criteria: `````expects the name.````` became
  `````expects the name. In `SharedMergeEdgeTest`, `a link to a shared root has its title and one to a lost root is left out` leaves the space of the lost root out of the shared projects, and still proves that the link to it is left out.`````

## Actor and model

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-29.
