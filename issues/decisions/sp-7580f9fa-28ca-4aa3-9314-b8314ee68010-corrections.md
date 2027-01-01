# Corrections to sp-7580f9fa-28ca-4aa3-9314-b8314ee68010

## 1. A move between two shared projects needs `moveItemOut.ts` (request 173)

**Question.** A company that a file has only from the project it leaves must not reach the target. In a move between two
shared projects the target makes its copies from the links that `takeItem` answers (`copiesForTarget` in
`moveItemBetween.ts`), and that answer does not say which links are of this kind. *Touches* did not name
`moveItemOut.ts`, where `takeItem` and `Taken` are.

**Rejected.** Finding these links again in `moveItemBetween.ts`: the half that makes the copies runs in the person's own
tenant, where the links of the space that is left cannot be read.

**Decision.** `Taken` gets one new field for these links. The Task says so, and *Touches* names the file.

**Exact changes**

- Task 1: `````no link to it and no copy of it reaches the shared project, whose members would else learn it.````` became
  `````no link to it and no copy of it reaches the shared project, whose members would else learn it. In a move between two shared projects, the half that takes the item out (`takeItem` in `moveItemOut.ts`) names these links in its result (`Taken`), and the target gets neither a copy nor a link from them.`````
- Touches: ``````moveItemBetween.ts`, `returnEdges.ts`````` became ``````moveItemBetween.ts`, `moveItemOut.ts`, `returnEdges.ts``````

## Actor and model

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-29.
