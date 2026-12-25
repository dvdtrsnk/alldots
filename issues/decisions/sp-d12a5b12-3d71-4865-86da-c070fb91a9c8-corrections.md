# Decision: what a member's waiting changes become when an item leaves a project they keep

Question: the table of section 10 puts "item moved out" into the column of a member who loses the whole project. There a waiting deletion is listed. What happens to it when only the item left? Asked by thr_yqynb2emi9, which builds `sp-d12a5b12-3d71-4865-86da-c070fb91a9c8` (12/05, pull request 2521). The controller agreed. Read at `b01059564`.

- **It counts as done** (chosen). The space is still listed, so nothing of it is given up, and the device sees a plain `404`. `replayOutcome` in `QueueReplay.kt` takes a `404` of a `DELETE` for a success today, because the item is gone for the person, which is what they asked for.
- *List the deletion* is rejected: the device cannot tell an item that was moved out from one that somebody else deleted, so every deletion made twice would be listed too.
- *Let the server say that the item was moved out* is rejected: it would tell the member something of a project or a personal tenant they do not belong to.
- A change and a text are not lost: the change is refused and listed as today, the text by section 6.

12/06, 12/13 and the client contract say nothing that contradicts this, and stay as they are.

## Exact changes

`issues/items/sp-d12a5b12-3d71-4865-86da-c070fb91a9c8.md`:

- ````` | M loses the project (removed, ended, item moved out) | ````` became ````` | M loses the project (removed, ended) | `````
- ````` | Inbox capture and a recording's audio | untouched: addressed to the person, sent once with their key; a recording whose event moved is uploaded at the old address, and a failed one stays with the recorder | the same | the same | ````` became ````` | Inbox capture and a recording's audio | untouched: addressed to the person, sent once with their key; a recording whose event moved is uploaded at the old address, and a failed one stays with the recorder | the same | the same |⏎⏎An item moved out of a project the member keeps is a `404` to them, like a deleted one: a refused change is listed as today, a text by section 6, and a waiting deletion counts as done. `````
- ````` nothing new for a write, the server follows it. A `404` stays a refusal. ````` became ````` nothing new for a write, the server follows it. A `404` stays a refusal, and that of a waiting deletion stays a success. `````
- ````` A write answered `410` on its read is not counted as an attempt. ````` became ````` A write answered `410` on its read is not counted as an attempt. Of an item moved out of a project the member keeps, their waiting change is listed, and their waiting deletion is done: the queue is empty and the deletion is not listed. `````
- ````` - `MovedPagesTest`: each page row of the table; ````` became ````` - `MovedPagesTest`: each page row of the table; a waiting text of an item moved out of a project the member keeps is listed with its new lines; `````

## Actor and model

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-25.
