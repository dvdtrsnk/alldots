# Decision: a project deleted from a page that is no longer shown

Question: on the Mac a person deletes a project from its page and opens another one before the deletion is over. What happens to the page they left? Asked by thr_nesm25zus7, which builds `sp-c904bfba-0245-4bca-9983-30d43b6d50f5`
(12/03, pull request 2526). The controller agreed. Read at `bd2ea3eac`.

- **Before the answer nothing more happens** (chosen): no question appears and nothing is sent. *Ask anyway* is rejected: the question would stand over a page that has nothing to do with it.
- **A deletion already sent still leaves its page on `gone`** (chosen). *Forget the page with the task*, as the branch does at `bd2ea3eac`, is rejected: the server took the project, and going back to
  the page would show one that no longer exists.
- **Only that page is left** (chosen). *Leave whatever page is shown* is rejected: the person would lose the page they work in.

## Exact changes

`issues/items/sp-c904bfba-0245-4bca-9983-30d43b6d50f5.md`:

- ````` While one runs a second request is ignored. An item that is no project ````` became ````` While one runs a second request is ignored. A page that leaves the screen before the answer asks and sends nothing; a deletion already sent still leaves that page on `gone`, also when nobody shows it, and no other page. An item that is no project `````
- ````` a shared one never gets `.deletion(.request)`; on `gone` the page leaves. ````` became ````` a shared one never gets `.deletion(.request)`; on `gone` the page leaves. A page that left the screen before the answer asks and sends nothing; one that left it after the deletion was sent is left on `gone`, and the page shown by then stays. `````

## Actor and model

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-25.
