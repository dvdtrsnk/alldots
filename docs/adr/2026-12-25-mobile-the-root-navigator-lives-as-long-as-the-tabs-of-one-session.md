---
status: accepted
date: 2026-12-25
area: [mobile]
supersedes: []
superseded-by: null
---

# On iPhone and iPad the root navigator lives as long as the tabs of one session

## Context

[[2026-10-24-app-owned-mobile-navigation-through-feature-routers]] lets `AppScene` hold the
window's root NavigatorUI `Navigator`, for the life of the window. A window outlives a session:
the person signs out and someone signs in without the window closing.

NavigatorUI registers the destination provider of `.onNavigationProvidedView` once, in a task of
the view the modifier is on, with the root navigator that view is under then. A page asks the
root of its own stack for the provider. So:

- a root navigator kept for the next session gets a second provider. The first one is freed
  while the dictionary that holds it is being written, its `deinit` writes to that dictionary
  too, and the app crashes;
- tabs that are handed another root navigator while they are on screen have no provider there.
  Every page and sheet they open is empty, with the text "Missing Provider" in a debug build.

The alternatives considered:

- **Replace the navigator in `AppScene` when a session ends.** The replacement is made by a task
  of the signed-out screen, and tabs already on screen take it with the next evaluation of the
  body, a switch of the tab for example.
- **Give the tabs the navigator's id as their identity.** A late replacement would throw away
  tabs the person is already using.

## Decision

`SceneTabs`, the view that shows the tabs of a signed-in session, holds the root `Navigator` in
its own `@State`. The navigator begins and ends with the tabs, and exactly one provider is
registered with it. Neither `AppScene` nor `AppComposition` holds it, and nothing replaces it.

This narrows [[2026-10-24-app-owned-mobile-navigation-through-feature-routers]] in this one
point. The rest of it stays: the composition never holds the navigator, no closure handed to
NavigatorUI captures the view that holds it, and the provider captures the composition weakly.

## Consequences

- However a session began or ended, its tabs have a navigator with their provider, whatever the
  order in which the signed-out screen's task and the first evaluation of the tabs run.
- `AppSceneNextSessionTests` opens a page in each tab after a sign-in, after the sign-in of
  another person and after a restored session.
