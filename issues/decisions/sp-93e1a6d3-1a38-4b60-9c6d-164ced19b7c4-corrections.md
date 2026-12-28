# Corrections to sp-93e1a6d3-1a38-4b60-9c6d-164ced19b7c4

## Who links from the side of the shared project

**Question.** The first criterion wants a member's link written from the side of the shared project. `isAnothersLink` (`movedItems.ts`) refuses such a link of a member who is not the owner with 400 `validation_failed`. What does the criterion ask for?

**Options.**

1. Open the relation routes to every member from that side. Rejected: the issue keeps the routes.
2. Drop that side from the criterion. Rejected: a member who became the owner can write it, and their old place must be emptied too.
3. Ask for it for a member who became the owner before the link. Chosen.

**Decision and reason.** From the side of the parent the criterion holds for every member; from that of the shared project for one who became its owner before the link. That is what the routes allow.

**Exact changes.**

- ````` The same holds when the link is written from the side of the parent and from that of the shared project. ````` became ````` The same holds when the link is written from the side of the parent; from that of the shared project, which the relation routes open to the owner of the shared project alone, it holds for a member who became the owner before the link. `````

## Actor and model

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-28.
