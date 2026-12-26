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

## An attached health record of a shared project (2026-12-26)

Question: sp-09838d58-02a7-4449-ae5b-3ebc3f79698d leaves the attached record to this issue. Does the record say what that is? Asked by the controller. Read at `55385153e`.

It said that an attached record is read in that turn and marked. It did not say that nothing around the record is opened, what a later turn gets, and it had no criterion.

- **One turn means one turn** (chosen), also for a history built again. *As today for the person's own records* is rejected: `readSempRefContext` reads an `item` reference anew whenever a history is built again, so the health of somebody else would go into the prompts of later turns that nobody attached it to. A `sleepNight` reference has the wanted rule already.
- The person's own records in the personal tenant stay as they are; this issue changes nothing there.
- `agentGrants/` joins *Touches*, because the allowance is checked there and the run and the record are in two tenants.

Exact changes in `issues/items/sp-e041f496-0481-4f23-9964-e2b9ced3bb7f.md` (line breaks inside a quote are written as `⏎`):

- ````` A record the person attached to the message is read in that turn, marked as section 3 says. ````` became ````` **The one exception:** a record that the person attached to a message to Semp is read by the turn of that message, that one item only, marked as section 3 says, whoever it belongs to. Its files, its subpages and what it is linked to are not opened by it. The allowance is a row of the personal tenant, where the run is (`agent_run_read_allowances`), so it is read there, before the scope of the space is entered. No later turn reads the record again: a tool refuses it, and in a history built again its reference reads as unavailable, as that of a sleep night does. Stored answers are redacted as today. `````
- ````` a conversation, a mail, an attachment, and a file saved from one, with their text and names, when the message is sent and when the history is built again. ````` became ````` a conversation, a mail, an attachment, and a file saved from one, with their text and names, when the message is sent and when the history is built again; a health record of a shared project (section 1) when the message is sent. `````
- ````` - A task of a shared project is attached by a member and named in the history; ````` became ````` - A health record of a shared project that belongs to somebody else is attached by a member: the turn reads it, marked as text of others, with the reference and with `item.get`. Refused in the same turn are another record of the project, a file and a subpage of the attached one, and every write to it. The next turn, without the record attached, is refused it by `item.get`, and a history built again holds nothing of it. Without the attachment no turn reads it.⏎- A task of a shared project is attached by a member and named in the history; `````
- ````` backend/packages/data/src/semp/, backend/packages/data/src/agentTools/, ````` became ````` backend/packages/data/src/semp/, backend/packages/data/src/agentGrants/ (the read of an attached health record), backend/packages/data/src/agentTools/, `````

## Actor and model

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-26.
