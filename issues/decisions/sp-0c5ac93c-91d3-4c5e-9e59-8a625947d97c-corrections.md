# Decision: corrections of sp-0c5ac93c-91d3-4c5e-9e59-8a625947d97c

## A copy or an original in the trash (2026-12-26)

Question: what does `POST …/copies` answer when the copy is in the trash of the space, and what does a request name when the copy or the original it would be translated to is in the trash or purged? Asked by thr_xvfw5wf72a; the controller accepted. Read at `e7fd2d7df`, the implementation at `c62810f4a`.

- **The route answers the copy in the trash** (chosen). *Making a second copy* is rejected: the first one can be restored, and the project would then have the person twice. *Restoring it* is rejected: a member put it there, and bringing in is no undo of that.
- **An id is translated only to an end that is neither in the trash nor purged, in both directions** (chosen). *Checking only the way into the space* is rejected: an item made in the personal tenant would be sent with the id of an original that is gone, and the whole request refused.
- **Such an id stays as it was sent.** It is handled like the id of a trashed item, with one exception that section 3 already has for a person without a copy: as the target of a relation it becomes the person's own link, as long as the item it names is live. *Refusing that too* is rejected: the item the person named is there.

Exact changes in `issues/items/sp-0c5ac93c-91d3-4c5e-9e59-8a625947d97c.md` (line breaks inside a quote are written as `⏎`):

- ````` `translateRequest.ts` does not name a copy with an `offer` and no `base`. ````` became ````` `translateRequest.ts` does not name a copy with an `offer` and no `base`. A request is translated between an original and its copy, in either direction, only when the end it is translated to is neither in the trash nor purged; otherwise the id stays as it was sent and is handled like the id of a trashed item, but as the target of a relation it becomes the person's own link while the item it names is live. `````
- ````` and the existing one when there is one. ````` became ````` and the existing one when there is one, also when it is in the trash; a purged one is made anew (section 1). `````
- ````` uses an existing copy and makes none: without one it stays ````` became ````` uses an existing copy that is not in the trash and makes none: without one it stays `````
- ````` - The last contact of a copy never goes back, ````` became ````` - A copy in the trash is what the route answers, and no second one is made; a purged one is made anew.⏎- An item made in the space that links to a personal person whose copy is in the trash or purged, and an item made in the personal tenant that links to a copy whose original is in the trash or purged, are both made, each with the person's own link to the item that was named. With both ends live the first links to the copy and the second to the original.⏎- The last contact of a copy never goes back, `````

## Actor and model

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-26.
