# Corrections to sp-3ed15c8d-afb6-43fa-805a-61586c0aa2e3

## Reverting with data in production

**Question.** The program summary was to say that a revert makes every database anew. Production holds real data since 2026-12-28. What does the summary say?

**Options.**

1. Keep the sentence. Rejected: it tells the reader to throw away real data.
2. Leave the database out. Rejected: the reader who reverts must know what becomes of it.
3. Say what a revert means for the database of production, which is not made anew. Chosen.

**Decision and reason.** The summary says how to revert the code and what that means for the database of production. Stored data must survive later versions.

**Exact changes.**

- ````` and how to revert: one merge, and every database is made anew from the baseline. ````` became ````` and how to revert: one merge, and what that means for the database of production, which holds data and is not made anew. `````

## Actor and model

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-28.
