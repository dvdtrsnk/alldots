# Corrections to sp-2667a70a-95d1-4b2c-8b43-37ddfa08bf08

## 1. The version an own change left, the places below a shared project, and *Touches* (request 169)

**Question.** Task 1 let a second own change go out whenever the item still had the version the first one left. When the first one was sent again over another member's change, that version holds their value too, and the second change would replace it without a word. Task 3 did not say how the device tells that no shared project stands below. *Touches* left out files the Task needs.

**Rejected.**

- Counting the version only when the write was made on a version alone. A first change sent again in the personal tenant, over a change of the person's other device, met no other member; the second one would be refused only because the project was shared in between.
- Counting every value an own write stored. A status another member had set to the same value before is theirs as well; undoing the own change would undo theirs without a word. A change made in a space is refused there today.

**Decision.** The version counts when the personal tenant answered the write (the answer names no space in `X-Alldots-Space`) or the write was made on a version alone. A status the server held already is not a value the own write stored. Task 3 names the condition and the read it needs. The acceptance criteria follow, and *Touches* names the files and the two places of the document. `ValueComparison.kt` stays listed; it need not change.

A limit stays: when the answer to a first change sent in a space is lost, the device cannot tell its own version from another member's, so a second change of another key is refused with both values.

**Exact changes:**

- Task 1, first rule: ````` - when the item's version is still the one that the device's last acknowledged own write of this item left, whatever the item holds; ````` became ````` - when the item's version is still the one that the device's last acknowledged own write of this item left, when the personal tenant answered that write or it was made on a version alone (a create still at version 1, or a change naming `ifVersion` that was not sent again over another's change), whatever the item holds; `````
- Task 1, second rule: ````` - otherwise for each key whose value on the server is what an own acknowledged write of this item stored. ````` became ````` - otherwise for each key whose value on the server is what an own acknowledged write of this item stored. A status that the server held already when that write was sent again does not count as stored by it, as for a change made in a space (`ValueComparison.foundSet`). `````
- Task 3: ````` Without such a project below it the requests stay those of today. For a member ````` became ````` Without a shared project of another space placed at a project that could stand below this one, the requests stay those of today; to tell whether such a place is below, the space's project list is read. For a member `````
- *Acceptance criteria*, `MovedQueueTest`: ````` With another member's value written between, the second change is refused with both values. ````` became ````` With another member's value written between, the second change is refused with both values. A first change sent again in the personal tenant over a change of the person's other device, then the share: the second change goes out. A status another member set to the same value before the first change went out: the second change of the status is refused with both values. `````
- *Acceptance criteria*, `MergedCollectionReadsTest`: ````` Without such a subproject the requests are the same as before. ````` became ````` Without a shared project of another space placed at a project that could stand below the page's, the requests are the same as before. `````
- *Touches*, shared data: ````` `QueueReplay.kt`, `OwnWrites.kt`, `ValueComparison.kt`, `ProjectMailDtos.kt`, `MergedCollectionReads.kt`, `MergedCalendars.kt`, `HttpTaskRepository.kt`, `MergedTaskRepository.kt` ````` became ````` `QueueReplay.kt`, `OwnWrites.kt`, `ComparedWrites.kt`, `WriteQueue.kt`, `ValueComparison.kt`, `ItemsApi.kt`, `ProjectMailDtos.kt`, `MergedCollectionReads.kt`, `MergedPages.kt`, `MergedFacets.kt`, `TenantSelections.kt`, `MergedCalendars.kt`, `HttpTaskRepository.kt`, `MergedTaskRepository.kt` `````
- *Touches*, document: ````` - `mobile/docs/architecture.md` (*Kept data*, *Projects of several tenants*) ````` became ````` - `mobile/docs/architecture.md` (*Kept data*, with the count of the reads that go after a moved item: four, the read after a task create among them; *Projects of several tenants*; the paragraph on the merged calendar, for the agenda) `````

## Actor and model

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-29.
