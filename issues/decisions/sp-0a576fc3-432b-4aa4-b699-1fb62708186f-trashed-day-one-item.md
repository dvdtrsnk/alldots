# One more existing assertion: a trashed day gets no second item

Correction of `sp-0a576fc3-432b-4aa4-b699-1fb62708186f` ([shared-spaces-10 37/39]): one row of *Existing assertions*. No rule of the Task changes. Asked by the implementing thread.

## Question

`boundEventCalendarMove`, "comes to the space from a second copy whose member's source gave way to another member's", expects a second item of a day that is in the trash. Does it stay?

## Decision and reason

No. Task point 5 leaves a version that meets an item in the trash, also one that is read for the first time, whether the trash waits, was sent or failed, so the day keeps one item. The new test asserts that nothing of the day is live while the item is in the trash, and that after the restore the version is on that same item, once. Checked by running the group "a day of the series trashed after the provider changed it" on `73f39a7da` with the old and the new test file: only this old assertion fails.

## Spec change

The exact old (`-`) and new (`+`) lines of `issues/items/sp-0a576fc3-432b-4aa4-b699-1fb62708186f.md`, in their order there:

```diff
+| `boundEventCalendarMove`, "comes to the space from a second copy whose member's source gave way to another member's" | while the day's item is in the trash, the exception of the second copy makes a second item of the day | no item: the version is left at the trashed item, and comes to that same item once it is restored (5) |
```

## Actor and model

- Actor: `claude-delegated-by-david`
- Model: `claude-opus-5-6`
- Date: 2026-12-26
