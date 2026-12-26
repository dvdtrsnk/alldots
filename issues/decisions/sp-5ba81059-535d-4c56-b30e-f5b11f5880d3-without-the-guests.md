# The sharing is served before guests can be changed through a project

Correction of `sp-5ba81059-535d-4c56-b30e-f5b11f5880d3` ([shared-spaces-11 08/09]), and of `sp-e06bf69e-f26f-49a1-90ff-653f7950f467` ([shared-spaces-11 17/17]), the *Blocked by* of both, and of the order in the epic `sp-5c245428-a287-4510-a69a-8b09b356ad28`. Asked and decided by the controller, checked by reading both records, the client contract and `feature/shared-spaces`.

## Question

Does serving the sharing of a project need `sp-e06bf69e-f26f-49a1-90ff-653f7950f467` ([shared-spaces-11 17/17]), which lets members change the guests of a connected event?

## Options considered

- Keep it in *Blocked by*. Rejected: nothing in the Task or the criteria needs it, and it is not started.
- Take it out only. Rejected: both change `projectTransfer/parts/{events,eventsReturn}.ts`, the route matrix and two documents, and without an order they could be built at the same time.
- **Turn the order round: 17/17 waits for this issue, and the gate 09/09 for both.** Taken.

## Decision and reason

No route, field, refusal or number of this issue comes from 17/17.

- Until it lands, `POST .../attendance/invitees` refuses for a bound Event of a space and `canInvite` and `canRemove` are false (sp-c07c84f7-756b-4e6a-b253-592796a9a1de). The clients follow these two values, so they show nothing that fails.
- The change of guests that section 2a names as a known limit is the one of a personal tenant (`calendarAttendeesChange`), for which the move into a space waits already.
- The job of 17/17 and what the return waits for because of it come together, in 17/17. Before it there is no such job that a return could overtake.

The text of 17/17 holds in this order. Its wait of the return is one more beside those this issue leaves as they are, and it always ends, since a change of guests is given up after five attempts, also in an account that needs a new sign-in.

The gate sp-74f39d4c-d2c0-45d2-b09e-6233d35aacfd goes on waiting for 17/17.

## Spec change

The exact old (`-`) and new (`+`) lines of `issues/items/sp-5ba81059-535d-4c56-b30e-f5b11f5880d3.md`, in their order there:

```diff
-**Blocked by:** sp-e06bf69e-f26f-49a1-90ff-653f7950f467, sp-fff1bb0e-bcbd-42f5-bc48-c5c7236ddf42, sp-77fa143c-90d1-4e73-83ee-31b64361ebe4, sp-09838d58-02a7-4449-ae5b-3ebc3f79698d, sp-ed8198a2-9de2-4d91-a787-9ee3930f842a, sp-c07c84f7-756b-4e6a-b253-592796a9a1de, sp-19132209-9180-4f4c-8cf1-d49fd8c6e73c, sp-cfcf11ff-9a98-4a28-a40d-3ff5eea00bce, sp-cf3964fa-aba2-405c-9e58-85e55a9a4423, sp-80e30530-0b02-4807-9faf-954a102c7921, sp-0a576fc3-432b-4aa4-b699-1fb62708186f, sp-96497fd7-9239-448b-9165-aeec86478f76, sp-3b69fa16-6f10-4e19-9827-1e825c6e0151
+**Blocked by:** sp-fff1bb0e-bcbd-42f5-bc48-c5c7236ddf42, sp-77fa143c-90d1-4e73-83ee-31b64361ebe4, sp-09838d58-02a7-4449-ae5b-3ebc3f79698d, sp-ed8198a2-9de2-4d91-a787-9ee3930f842a, sp-c07c84f7-756b-4e6a-b253-592796a9a1de, sp-19132209-9180-4f4c-8cf1-d49fd8c6e73c, sp-cfcf11ff-9a98-4a28-a40d-3ff5eea00bce, sp-cf3964fa-aba2-405c-9e58-85e55a9a4423, sp-80e30530-0b02-4807-9faf-954a102c7921, sp-0a576fc3-432b-4aa4-b699-1fb62708186f, sp-96497fd7-9239-448b-9165-aeec86478f76, sp-3b69fa16-6f10-4e19-9827-1e825c6e0151
```

The exact old (`-`) and new (`+`) lines of `issues/items/sp-e06bf69e-f26f-49a1-90ff-653f7950f467.md`, in their order there:

```diff
-**Blocked by:** sp-c07c84f7-756b-4e6a-b253-592796a9a1de, sp-19132209-9180-4f4c-8cf1-d49fd8c6e73c
+**Blocked by:** sp-5ba81059-535d-4c56-b30e-f5b11f5880d3, sp-c07c84f7-756b-4e6a-b253-592796a9a1de, sp-19132209-9180-4f4c-8cf1-d49fd8c6e73c
```

The exact old (`-`) and new (`+`) lines of `issues/items/sp-5c245428-a287-4510-a69a-8b09b356ad28.md`, in their order there:

```diff
-sp-09838d58-02a7-4449-ae5b-3ebc3f79698d (14/14, health records) sp-77fa143c-90d1-4e73-83ee-31b64361ebe4 (15/15, what a returned project leaves at a person), sp-fff1bb0e-bcbd-42f5-bc48-c5c7236ddf42 (16/16, who a new task belongs to) and sp-e06bf69e-f26f-49a1-90ff-653f7950f467 (17/17, the guests of a connected event). The number is no order: 08/09 (sp-5ba81059-535d-4c56-b30e-f5b11f5880d3) waits for 11 to 17, and 09/09 (sp-74f39d4c-d2c0-45d2-b09e-6233d35aacfd) for all. sp-20cf1b6b-a500-4791-b4bb-f03bd0b4b200 of epic 13 comes before sp-cfcf11ff-9a98-4a28-a40d-3ff5eea00bce.
+sp-09838d58-02a7-4449-ae5b-3ebc3f79698d (14/14, health records) sp-77fa143c-90d1-4e73-83ee-31b64361ebe4 (15/15, what a returned project leaves at a person), sp-fff1bb0e-bcbd-42f5-bc48-c5c7236ddf42 (16/16, who a new task belongs to) and sp-e06bf69e-f26f-49a1-90ff-653f7950f467 (17/17, the guests of a connected event). The number is no order: 08/09 (sp-5ba81059-535d-4c56-b30e-f5b11f5880d3) waits for 11 to 16, and 09/09 (sp-74f39d4c-d2c0-45d2-b09e-6233d35aacfd) for all, 17/17 among them. 17/17 waits for 08/09: both change the parts of the move that take events. sp-20cf1b6b-a500-4791-b4bb-f03bd0b4b200 of epic 13 comes before sp-cfcf11ff-9a98-4a28-a40d-3ff5eea00bce.
```

## Actor and model

- Actor: `claude-delegated-by-david`
- Model: `claude-opus-5-6`
- Date: 2026-12-26
