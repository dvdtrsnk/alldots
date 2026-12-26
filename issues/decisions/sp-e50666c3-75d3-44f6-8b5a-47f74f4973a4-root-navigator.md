# Pages stay empty after a sign-in and a switch of the tab

Issue `sp-e50666c3-75d3-44f6-8b5a-47f74f4973a4`. Looked up in the code at `7efc6666a` and in NavigatorUI 2.1.5.

## Question

Since `4102c4738` the signed-out screen puts a new root navigator into `AppScene`, and pages opened after a sign-in and a switch of the tab have no provider for their screen. The commit cannot simply be taken back, because it prevents a crash. Who holds the root navigator, and for how long?

## Options considered

- *Take the replacement out.* Rejected: the crash returns. The tabs of the next session register their provider with the navigator that still holds the old one, which is freed while the dictionary is being written and writes to it in its `deinit`.
- *Read `rootNavigator` in the body of `AppScene`, so that the tabs get the new one at once.* Rejected: it repairs the likely course only. The navigator is still replaced by a task of another screen, and a sign-in that is faster than this task has the same defect.
- *Give the tabs the navigator's id as their identity, so that they are built anew with it.* Rejected: a late replacement would throw away tabs the person is already using.
- *Keep the navigator and register the provider again each time.* Rejected: it is what crashes, and NavigatorUI offers no public way to do it.
- *Repair NavigatorUI or change its version.* Rejected: a fork or an update of a dependency for something the app can order itself.
- *The view of the tabs holds the navigator.* Chosen.

## Decision

The view that shows the tabs of a signed-in session holds the root navigator in its own `@State`. One navigator, one provider, one life of the tabs. The composition still never holds it. The accepted ADR `2026-10-24-app-owned-mobile-navigation-through-feature-routers.md` says that `AppScene` holds the navigator of the window. A new ADR narrows it in this point, as others in the repository do; the rest of the old one stays accepted, so it is neither edited nor marked as superseded. The issue asks for the behavior first: when the trial shows another cause, the implementer repairs that one within the same files.

The parent is the program epic, as for the three defects of the preview. Epic 11 is the server side of shared projects, and its last issue checks that epic; this defect belongs to neither. It blocks no other issue.

## Reason

The navigator and the provider registered with it then begin and end together, whatever began or ended the session. No order of tasks has to be right.

The person cannot open anything after a sign-in, in every tab, until the app starts again with a stored session. So the evidence is a trial by hand on an iPhone and an iPad, first of the fault and then of the repair. The tests are written and compiled, but the owner's decision is that Apple tests do not run.

**What is known and how.** Measured by another thread on one simulator: a build from before the commit is fine, two from after it fail, and one without the line opened a page in the Journal tab. Read, not run: how NavigatorUI registers and looks up a provider, why the old one crashed, and that a start with a stored session does not replace the navigator. Not proven: that the tabs get the new navigator with the next evaluation of the body. The chosen repair itself was not tried.

## Actor and model

- Actor: `claude-delegated-by-david`
- Model: `claude-opus-5-6`
- Date: 2026-12-25
