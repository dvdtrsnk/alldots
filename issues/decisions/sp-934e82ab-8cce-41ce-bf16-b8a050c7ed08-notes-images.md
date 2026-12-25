# Decision: the notes of a copied person or company have subpages and no images

Question: `sp-934e82ab-8cce-41ce-bf16-b8a050c7ed08` (11/04) asks to copy the images of a notes page and to test one. sp-0c5ac93c-91d3-4c5e-9e59-8a625947d97c (11/10) dropped them for its sync. Do both say the same?

People and Companies have a locked schema without a property of the type `file` or `image`, and the page model has no block of an image, so a notes page cannot hold one.
Options: *keep the words here* (rejected: the criterion cannot be tested as written, and the two records would differ), **leave the images out in both places** (chosen, as
accepted by the controller). A third sentence of the same paragraph, on what is added in the space, named them too and changes with them. The files and images of the project's own items, which this issue moves, stay as they are.

## Exact changes

`issues/items/sp-934e82ab-8cce-41ce-bf16-b8a050c7ed08.md`:

- ````` with its images and its live subpages under new ids ````` became ````` with its live subpages under new ids `````
- ````` the notes of a linked person with an image and a subpage. ````` became ````` the notes of a linked person with a subpage. `````
- ````` A subpage or image added there comes with it. ````` became ````` A subpage added there comes with it. `````

## Actor and model

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-25.
