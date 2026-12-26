# Decision: When 13/04 asks for an approval before data leaves the product

Question: section 3 asked for the approval only "after a tool returned such text". Text of others also reaches the model by a reference attached to a message, by the system prompt and by the history. Does it need the approval too? Decided by the controller after request 85. Read at `6420d42e2`.

- **Any way counts** (chosen): the danger is that the model has read the text, not how it came. `such text` is what came from a shared project, and a draft that quotes kept mail.
- *Only the answers of tools* is rejected: attaching a mail to a message would go around the approval.
- *Only the turn the text came in* is rejected: the model still reads it in every later turn, from the kept session or from a history built again.
- *An approval for every call that sends data out* is rejected: a chat without such text would change, which nobody asked for.

The project's agent has the notes of a shared project in its prompt, so its MCP calls are held as soon as the project has notes. The marks on the notes of a personal project alone hold nothing, as today: they are the person's own.

## Exact changes

`issues/items/sp-e041f496-0481-4f23-9964-e2b9ced3bb7f.md`:

- ````` After a tool returned such text, a call in the same turn that sends data out of the product (mail, an MCP tool without approval) needs the person's approval. ````` became ````` What asks for an approval is text of others: whatever came from a shared project, and a draft that quotes kept mail. The marked notes of a personal project alone hold nothing, as today. Once such text has reached the model in any way (the answer of a tool, a reference attached to a message, the system prompt, or the history of the chat, kept or built again), every call after it that sends data out of the product (mail, an MCP tool without approval) needs the person's approval. `````
- ````` in a member's chat and with the project's agent. ````` became ````` in a member's chat and with the project's agent.⏎- An MCP tool that needs no approval of its own is held for one when such text came by the answer of a tool, by an attached reference, by the system prompt, and by an earlier turn whose history was built again, one test each. In a chat that holds none of it, and with the agent of a personal project that has notes, the tool runs as today. `````

## Actor and model

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-26.
