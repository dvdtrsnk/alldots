# Decision: sp-67069851-d27d-47bf-bc7d-8823a0b392a8 (the exit criteria read word by word)

## Question

The first handover of the exit check called the second exit criterion of sp-dc56e57f-ac91-4f54-be09-215b7b2a0ff8 met and in the same breath named a gap: ten personal routes that name a
space are not tried by the route isolation suite in a role that may not use them. The review of pull request #2431 refused that, and rightly. Two readers who had not written the handover then
read it again: one compared the whole route matrix with the suite, one every criterion and every sentence of the epic with its evidence. What becomes of the differences?

## Options considered

1. The missing cases of the routes.
   - *Narrow the criterion to what is tested.* Rejected: a criterion is not changed after the check that failed it.
   - *Leave them as a limit, since a temporary test showed every answer right.* Rejected: the criterion asks for cases, and a later change of a check would go unnoticed.
   - *An issue of tests only, in this epic.* Chosen: sp-9df78406-ea53-46ea-956b-8ea8e304e9fd. The reader found more than the ten: single roles left out, a comparison that covers a part of the
     tables, and routes that name a space through a query, a proposal or a page nobody stored yet.
2. Three behaviors whose permanent tests cover a part of the sentence, and documents that do not say what the code does.
   - *Leave them as limits.* Rejected for the same reason, and because one criterion asks for documents that are true.
   - *One issue of tests and documents.* Chosen: sp-146a123b-d25e-4152-a47e-e70193b508c0.
3. Two sentences of the epic that a later decision had already settled otherwise, which nobody carried back into the epic.
   - *Change the code to the older words.* Rejected: both decisions weighed that and gave their reasons.
   - *Correct the sentences and cite the decisions.* Chosen, for these two alone.

## Decision

- Both issues are children of the epic, approved, and block this one. Neither changes product code. No route of the matrix was found to answer wrongly.
- The two sentences of the epic change as below:
  - the purge: `sp-7ad9873d-16aa-49f8-b5ce-2f2ca152f8b3.md` keeps what records what an agent got, and `sp-fa92731a-de55-40f7-8182-12ac093a0189-places-of-the-id.md` settled the full list of the places where the
    bare id stays;
  - the lost change: `sp-da947f17-ffba-4161-a46f-5656ba6844d7.md` and Task 2 of that issue tell the member whose calendar the event is in.
- The epic is an unapproved record, so its change needs no approval.
- The number 26 between the two issues belongs to a calendar issue that another thread writes.

## Spec change

- New: `issues/items/sp-9df78406-ea53-46ea-956b-8ea8e304e9fd.md`, `issues/items/sp-146a123b-d25e-4152-a47e-e70193b508c0.md`.
- `issues/items/sp-67069851-d27d-47bf-bc7d-8823a0b392a8.md`, the line **Blocked by** gets both at its end.
- `issues/items/sp-dc56e57f-ac91-4f54-be09-215b7b2a0ff8.md`, behavior specification:
  - old: "The purge of an account leaves no row in any space that names it, except the actor's id inside a decided approval request."
  - new: "The purge of an account leaves no row in any space that names it, except the bare id in the places that `docs/architecture/tenancy-and-security.md` lists under *Account deletion and purge*, such as
    the actor inside a decided approval request."
  - old: "a change that a deletion overtakes is told to the person who lost it."
  - new: "a change that a deletion overtakes is told to the member whose calendar it is."

## Actor

`claude-delegated-by-david`, decided by `claude-opus-5-6` on 2026-12-24.
