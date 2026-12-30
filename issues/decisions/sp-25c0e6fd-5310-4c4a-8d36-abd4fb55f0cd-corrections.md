# Corrections to sp-25c0e6fd-5310-4c4a-8d36-abd4fb55f0cd

## The tool of the Inbox card, and two files (2026-12-30, request 193)

**Question.** The implementer found that no session of an agent is offered `inbox.proposal.get`: the tool answers only in a run of the thread of an Inbox card, and `createAgentSessionFactoryForRun` composes no module tool for a thread of kind `item`. The table asks for each read tool as a session calls it. The type test and the error flag of a tool result also need files that *Touches* did not name in full.

**Rejected.** To leave the row out: the table would no longer hold every read tool. To offer module tools in the thread of a card: that changes what Semp can do and is no part of this repair.

**Decision.** The controller accepted the exception: this one tool is called through the composer of the module tools itself, which is where the mix-up was. The export in the index of the data package is allowed when the type test stands outside that package.

**Exact changes**

- Acceptance criteria: `````so a new read tool without a row fails the test.````` became
  `````so a new read tool without a row fails the test. The one exception is `inbox.proposal.get`: it is called as a composed tool of `resolveModuleAgentToolsForRun` on a run of the card thread, because `createAgentSessionFactoryForRun` composes no module tool for a thread of kind item.`````
- Touches: ``````sharedProjectWorld.ts` only for what it needs````` became
  ``````sharedProjectWorld.ts` only for what it needs, the error flag of each tool result included`````
- Touches: `````- `backend/packages/data/src/agentTools/`: one new file with the type and the function````` became
  `````- `backend/packages/data/src/agentTools/`: one new file with the type and the function⏎- `backend/packages/data/src/index.ts`: the export of what the type test needs of that file, unless the type test stands in the data package`````

## Actor and model

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-30.
