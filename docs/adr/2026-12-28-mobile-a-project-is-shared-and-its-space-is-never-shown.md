---
status: accepted
date: 2026-12-28
area: [mobile]
supersedes: [2026-12-21-mobile-a-personal-event-is-shared-into-a-space-from-its-details]
superseded-by: null
---

# A project is shared, and its space is never shown

## Context

A shared project lives in a space, a tenant of its own that the server makes when the project is shared. The apps also
offered that space as a thing of its own: a list of spaces with their settings, an overview of each, a space to put a
new item in and "Share to a space" on a personal event. A person then had two places for one thing, and a project moved
between them when it was shared.

## Decision

- **A person shares a project.** The space is the tenant the project lives in. No screen, text, link or notification of
  an app offers, names or says the word "space"; where a space has to be told apart, it is named by its project.
- **Nothing is put into a space on its own.** An item gets there by its project field, where it is created in a shared
  project or moved there by the server, or by a decision that names a project: an Inbox card, the task or the copy of a
  linked mail thread, an accepted merge proposal.
- **There is no screen of a space.** The screens of a shared project are the project's, over models of its tenant.
  Tasks open in the person's merged list, and lists are merged on the device.
- **Code names keep `space`.** It is the word of tenant isolation, which types, keys and routes share with the server,
  and renaming them would touch every reviewed rule for no gain to a person.

## Alternatives considered

- *A list of spaces beside the projects.* It is two places for one thing, and a project moves between them when it is
  shared.
- *Attaching a single event to a space.* It cuts the event from the other items of its project, gives it a new id and
  is refused for an event with links.

## What this narrows

The records below stay accepted. These sentences of theirs no longer hold.

- `2026-12-26-mobile-space-content-follows-a-returned-project`: "Its overview shows its databases and the member's
  pinned projects." There is no overview of a space.
- `2026-12-19-mobile-the-calendar-merges-a-persons-tenants-on-the-device`: the app opens a space event "as its
  Podrobnosti alone", and the list under "What a space's calendar cannot do yet". The event opens as any event does,
  and a space serves the whole calendar.
- `2026-12-20-mobile-a-spaces-recordings-and-transcripts-are-served-from-the-space`: "The space's overview always has
  its Recordings row", "the page of a space's event is not offered" and "A transcript's event is named and not opened".
  The recordings of shared projects are in the person's list of recordings and on the
  project's page, an event of a shared project has its page,
  and a transcript's event opens.
- `2026-12-22-mobile-the-calendar-shows-a-spaces-times-on-the-persons-clock`: under "A space's own screens keep the
  space's clock", "Its tasks, its groups on Today": of those screens only the Podrobnosti sheet is left. "The owner of a
  space sets its zone": the zone is the one the owner had when the project was shared.

## Consequences

- A new screen or text about shared content speaks of the project.
- A space made without a project has no screen in the apps.
