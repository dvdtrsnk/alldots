# Corrections to sp-8b503ceb-c8c6-4339-94db-d88fb3c5b2c8

## The deleted page of the trash row (2026-12-30, request 202)

**Question.** The row `trashedItems` of the acceptance criteria deletes a page with its subpage while both are linked to a task of the project. No seeded relation joins a page and a task, and the schemas of both databases are locked. What are the two linked to?

**Rejected.** To insert the edges past the production writes: the table makes its rows through them. To link only the page: the row is there because two linked pages that were deleted as one thing count twice today.

**Decision.** They are linked to a live row of an inline database of the project, whose schema a person can extend. Such a row belongs to the set that moves (`projectSet.ts`), so the condition of the Task reaches both pages the same way. The preview still says 4: the task, the page with its subpage, the deleted row, the archived database.

Exact changes: in the row `trashedItems`, "a task of the project" becomes "a row of an inline database of the project" for the page and its subpage.

## Actor and model

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-30.
