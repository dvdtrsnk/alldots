# Decision: how a project moves into its hidden space and back

Question of the program epic (sp-8f57fc03-6223-440a-a6b1-525a9f722da6) after the owner's change of 2026-12-25: a person shares an
existing project. The project lives in the personal tenant (**A**), and row-level security gives access to a whole tenant only, so
the project must live in a tenant of its own, the hidden space (**S**), and come back when the sharing ends. Nothing may be lost or
doubled, whatever stops or runs at the same time.

The facts were read from the code of `origin/feature/shared-spaces` at `8966186c5` by twelve readers. The way was measured on a
throwaway PostgreSQL with the real baseline and the real runtime role, tried with Yjs, and attacked by two reviewers who had not
taken part. What they broke is repaired below.

## 1. The way

Options considered:

| Way | Verdict |
|---|---|
| A `SECURITY DEFINER` function that updates `tenant_id` | Rejected. It is a privileged function that writes the rows of any tenant, which `backend/review-rules/rules.md` rates critical |
| Copy with new ids and a map, then delete the originals | Rejected. Ids stand in Yjs documents, JSON values, Markdown links, notifications, approvals and on devices that are offline. What the map misses is lost silently |
| A job of several steps that leaves half of the project visible or frozen for minutes | Rejected for the same map and for the state between |
| Two transactions through a staging table | Rejected. It needs no exception, but between the commits the project is in neither tenant, every reader sees it missing, and only a forward repair helps |
| Composite primary keys `(tenant_id, id)` | Rejected. It would allow a copy with the same ids beside the original, and touches every lookup by id in the backend |
| **One transaction of the ordinary runtime role that keeps the ids: it deletes the rows in the source and inserts them in the target, with the tenant scope switched once in between** | **Chosen** |

Decision: the chosen way, inside a small job. The job prepares everything that is large (the hidden space, the bytes of files, the
content of pages), the transaction (**the move**) carries the rows, and repeatable steps tidy up afterwards.

Reason: the item is in exactly one tenant at every moment, an interrupted move leaves nothing behind, and every id that anybody
holds stays valid. Row-level security applies to every statement, each of which sees one tenant. The database role gets no power it
does not have: it can choose any tenant for any transaction today. What the way costs is one sentence of
`docs/architecture/tenancy-and-security.md` ("never one transaction over both"), which gets this one named exception. RLS proves that
a statement sees one tenant; it does not prove that the right rows cross. That rests on the closure, the classification of tables and
the counts, and is what the tests must show.

### What was measured

On 2026-12-25, with the real baseline in a throwaway PostgreSQL 18.4 (production runs 16) with `fsync` on and the runtime role
`alldots_data` (no superuser, no BYPASSRLS), on the shared Mac mini under a load of 33 to 45. Read the times as upper bounds.

- **It works under row-level security.** `UPDATE items SET tenant_id` and an insert of a row of the source in the target's scope are
  refused with `42501`; delete, switch, insert passes. After every phase a count over all tables with RLS showed rows of exactly one
  tenant. The deferred keys of rows written in the source are checked at commit and pass.
- **Nothing lost, doubled or left behind.** A project of 80 items and one of 5,030 items with 12,196 inner edges and 200 pages:
  as many rows inserted as deleted, no row left in the source, no table of a third tenant changed. For the small one every table was
  hashed, and it was byte for byte the same after the way there and back.
- **Time.** The small project 0.33 s. The big one 13.6 to 21.3 s in six runs, with its rows locked for almost all of it; 94 MB of WAL,
  29 MB of rows in a client that grew to about 200 MB. The commit itself takes at most 10 ms. The largest parts: deleting the
  items 4.6 to 8.0 s, inserting search rows 2.1 to 5.7 s, edges 1.7 to 2.8 s, items 0.9 to 2.1 s, the deferred keys 1.1 to 2.3 s. Search rows
  are rebuilt by jobs and so do not have to cross.
- **Pages must not cross in the transaction.** With their 200 documents and 100,000 updates of history the same move took 63.5 s.
  Without them the original documents stay, which needs `docs.item_id` to be nullable and emptied **before** the items are deleted: its
  key deletes them by a cascade otherwise.
- **The order of the tables matters**, because some keys are not deferrable: `items` and `item_search_index` to `databases`, `value_link_sources` to
  `value_links`, `view_items` to `views`, `heartbeat_occurrences` to `project_heartbeats`, `member_property_values` to `properties`. Rows go
  in this order and come back in the reverse one.
- **A page after Yjs garbage collection** shows the same content and has the same state vector, no longer holds the deleted text, and
  takes late updates of clients that were offline. What was edited in the space applies to the original document again.
  About 9 to 18 ms for a document of 0.93 MB.

- **Why the big one takes that long, and what helps.** Deleting an item asks each of the 52 keys to `items`, for every row. The size of a batch
  changes nothing. Leaving the search rows to jobs does: 7.5 to 11.0 s in three runs instead of 13.3 to 15.8 s.
- **Locks.** No table is locked as a whole, and the lock table does not grow with the project. The rows of the project are locked to the
  end; reads of them do not wait. Another project of the same person and other people do not wait on the way into the space.
  A writer to the project waits and then finds no row, or fails at its commit with `23503`. The cardinality trigger holds
  one lock per relation definition of the target until the commit, so on the way **back** every new edge of the owner waits; edges
  are therefore inserted last. The measured move took neither the project-tree lock nor the search-flush lock of a tenant, for which every new
  edge asks: the first is taken in shared mode, and the search work is queued after the move.
- **Races of two connections.** `DELETE ... RETURNING` carries every value that was confirmed before it. The set has to be read again after
  the locks. Two writers broke the first design: an edit of a page that waited was confirmed into the detached original, and a subpage, whose
  parent is named without a foreign key, stayed behind without an error. Both are closed by the rules of section 2. A create key has to be
  reserved first and looked up in `moved_create_keys` afterwards; the other order makes a duplicate.
- **A killed server process.** Ended in six phases of the small move and at three moments of the big one: no table differed from before.
  Of 40 ended around the commit, 39 left the project whole in the space and one whole in the source. So after a lost connection the job
  reads where the project is before it does anything.

Not measured: PostgreSQL 16 on the production server, a machine without other load, two moves at once, and the return's shorter wait with the edges last. The
tests of sp-6ba8b9a9-92b6-4773-9fdb-4be2ed46ddca and sp-b76a935d-a98e-49ac-8805-76eccab2315e and the measurement of
sp-74f39d4c-d2c0-45d2-b09e-6233d35aacfd cover them; a move that holds its locks longer than 10 seconds there is a finding.

## 2. One transaction, two halves

- One helper, `moveBetweenOwnTenants`, is the only code beside the pool that sets `app.tenant_id`. It takes the id of a transfer and
  two functions, one per half. It reads both tenants from the transfer's row under a lock, never from its caller.
- Each half has its own tenant scope (`AsyncLocalStorage`) and its own transaction owner, so jobs, notifications, hooks and
  pre-commit work belong to the tenant of the half that made them. Everything for the source, its change log, its jobs and its
  notices, is written before the switch. The switch happens once, the helper refuses a savepoint, and no ordinary store function
  that starts hooks or jobs is called in a half.
- The content that crosses is what `DELETE ... RETURNING` gives, table by table, children before parents. Reading first and deleting
  later would lose an edit that was confirmed in between. Before the items go, a fresh statement checks that no row that would go with
  them by a cascade is left. Inserted rows are counted against deleted ones. Any difference rolls back.
- The rows cross in the memory of the process. Temporary tables have no row-level security and can hide a real table of the same name.
- Rows keep their ids, versions and times (`deleted_at` to the microsecond). The ids of databases, properties and relation
  definitions differ per tenant and are mapped by key.
- Every tenant table, every column that names an item, every unique key that does not begin with the tenant, and every queue task
  that names an item has a class in one list. A test compares the list with the catalog and fails for one without a class.
- Unique keys on a project's id alone (`project_agent_guidance`, `project_mcp_grants`, the drift heartbeat) begin with the tenant
  from now on. The move locks its items `FOR UPDATE`. Whoever stores the id of an item where no foreign key ties it (a series, a parent
  page, instructions, a heartbeat) holds that item at least `FOR KEY SHARE`, and whoever writes to a document reads after its lock that the
  document still belongs to its item.
- A deadlock, a lock that is not given within 5 seconds, or a file or page that changed since it was prepared rolls the move back,
  and the job tries again.
- The Inbox cards that name an item and the columns of the inline databases are locked before the items, the tree locks (shared) and the
  edges after them. That is the order most writers use; for the others the rule above holds, and the writer is repeated by the API.

## 3. What belongs to a project

- The root and its live subprojects; the tasks whose own project is in that set, with their subtasks unless a subtask has a project
  outside; a series by the project of its current task; events with their stored days; transcripts by their own project, or by their
  event when they have none; files; pages and their subpages; inline databases with schema, views and rows. The set is the one the
  last reading under locks gives, not the union of the readings.
- **The trash stays with the owner.** A person who deleted something before sharing did not share it. A link from the trash into the
  project becomes a pointer. A cancelled day of a series goes along as an exception date,
  and so does a stored day that stays because its own project is elsewhere; a stored day that moves without its series becomes a skipped date
  of the owner's series. The trashed rows of an inline database stay in a hidden database with its plain columns, since a row
  cannot be without one.
- **A file used elsewhere too**, and every **person and company**, is copied and gets a new id; the owner's side keeps the map from the
  original to the copy. A copied person or company has every value and the notes page (owner's decision of 2026-12-25), and a
  person's companies are copied too; what else is linked to it stays with the original. The map keeps the values the copy was made with, to tell later who changed what.
- **An edge that is cut becomes a pointer** in the owner's tenant with two ends of the form (tenant, item), unless the other end has a
  copy; then the edge to the copy is the truth. A later transfer of either end rewrites the pointer.
- **Rows that have no place in a space** are parked in the owner's tenant, from a closed list of tables with typed readers. So is
  the part of a row that names something on the other side: a condition of a view, an event in a task's trail, a relation of an inline
  database to one that stays.
- **Pages cross as a new document** with their present content. The stored state of a page holds every text ever deleted from it,
  and the sync socket sends that state to whoever may read the page. The new document is the state after Yjs garbage collection. The
  original document with its history stays in the owner's tenant, no longer tied to an item, and nobody else can reach it, whoever owns
  the project later.
- Values computed by the server cross by a list of allowed keys. The reason of a recording's event recommendation names other
  events of the owner and stays. Search rows are built anew in the space.
- Options of a select go along when a moved item uses them. The names of areas never do.
- Personal values (pin, order, reminders, alarm, alert, travel time) become the owner's member values. Private notes are never put into
  shared text.
- The agent's instructions and heartbeats move. A heartbeat gets a new id and the time it was due; the original is kept for the
  history, points to its successor and is neither listed nor switched on. Old runs, chats and decided approvals stay in the owner's
  tenant.
- Every event moves (owner's decision of 2026-12-25). One of a writable calendar that the owner organizes stays bound to it as `sourceOfTruth`, with a change that waits for its
  push; with guests it is locked (`guestsInvited`): only a person whose own calendar has the same event with the right to change it changes its calendar fields. One that somebody else organizes, or of a read-only or subscribed calendar, is bound to a source that no code can write to (`mirror`). For one whose guests or organizer are
  reached by mail, mailbox and invitations stay in the owner's tenant. The rows are moved and no hook runs, so nobody is mailed and nothing is deleted at a provider.
- A health record does not cross in the transaction either. It stays with the owner behind a pointer; a step after the move copies it into the space, and the return erases
  the copy instead of taking it along (section 4b of the decision on shared projects). A grant of the project's agent on a sensitive database is parked.
- Mail does not cross in the transaction. The thread stays with the owner behind a pointer, and a step after the move copies it into the space; see section 4a of
  the decision on shared projects.

## 4. Preparation

- A row of the global table `project_transfers` (ids, direction, state, lease, error code; no content) is written with the hidden
  tenant, the owner's membership, the invitations and the job in one transaction. A repeated request finds it. A project whose
  ancestor or descendant has an unfinished transfer is refused.
- The hidden space stays `provisioning` until the move commits, so nobody can enter it. The deploy seed leaves it alone.
- Bytes are written under a key of their own per attempt, compared with size and hash while they stream, flushed and renamed, and only then
  recorded. The move accepts recorded copies only. The key keeps its second segment (`files`, `transcriptions`), because `blobs` is what
  the daily sweep deletes.
- Pages are written into the target as documents without an item. The move ties them to their items after it checked that the
  source did not change, and writes the few that did again.
- The project stays usable during all of it. When the sharing fails for good, the hidden space is purged, provided it is still
  `provisioning`, and the project is as it was. An invitation is sent after the move only.
- After the move's commit nothing fails. What is left (search, old files, invitations, the purge) is tried ten times and then every hour,
  and the operator is told. `failed` would tell the owner that the project is as it was, although it has moved.

## 5. The return is not the same machine turned round

- It takes everything the space holds, not a walk from the root: what members added without a project comes too. It locks the space's
  tenant row and all its memberships first and ends them in the same commit, so nobody can write beside it.
- A file, person or company that has an original folds into it. Only what a member changed counts; it fills an empty field of the original. A differing value
  and a notes page members wrote on come to a page of their own at the original, which no copy for a space ever takes along (sp-77fa143c-90d1-4e73-83ee-31b64361ebe4). A member must not be able to change the owner's
  address book, and the members of one project must not read those of another. A blob whose bytes the owner's tenant already holds is
  mapped to that one.
- A page gets its original document back with the changes of the shared time appended, so its history is whole.
- Instructions that differ and were not last saved by the owner wait for the owner's review, and a heartbeat that is new or changed comes
  back switched off. In a personal tenant an agent may write to nearly everything.
- A copied mail thread whose original the owner has is erased and its pointer becomes an edge; any other moves to the owner as mail without a mailbox.
- Pointers become edges where the relation has room; parked rows are put back where their other end still exists
  and nothing that was changed in the shared time is overwritten by them. What cannot be restored is
  named in the report of the return.
- Authorship, assignees and personal values of others are cleared, and the version of a changed item rises.
- Deleting a shared project is the return and the trash in one commit. Agents stay off.
- A return that fails leaves the project shared and purges nothing. The purge of a space first asserts that only the rows of its seed are
  left; anything else is moved first.
- An account is closed only when each shared project with other active members is ended or handed over. One without them goes with the
  account.

## 6. Requests that come too late

Options considered: the device learns the new tenant and sends its waiting changes again; the server forwards them; both.

Decision: **a write follows its item on the server**. A device that was offline goes on sending what it has to the address it knows. When
the item a write is about is not in that tenant, the edge looks for it in the other tenants of the session's user, checks the
membership and the role as for any request in a space, translates the ids of databases and properties and the personal keys, runs the
same route there and says in the answer where the item lives now. A read gets `410 item_moved` with the space, so that a screen
opens the right one. An item that only is the target of a write (a personal task linked to a moved project) makes a pointer, or is
mapped to its copy. A create whose first answer was lost gets the item it made. A write whose space has ended by a return follows into the
owner's personal tenant for as long as the account exists. The space is purged by then, so the return keeps in the owner's tenant which id and which
key became which (`moved_ids`), for everything it had to renumber or rename.

Reason: the waiting changes of a device name databases, properties, options and other waiting items. A phone cannot translate them, and
one entry sent back and forth would hold its whole queue. On the server there is one place, the map of copies is at hand, and a phone that
slept for weeks needs to know nothing. Isolation is untouched: only tenants of the asking session's user are asked, and an agent, a job and a token get
the plain `404` as today.

## 7. Limits accepted

- While a project is shared its page versions from before the sharing cannot be read, also by the owner; they come back with the return.
- A subpage in the trash whose page is shared can be restored only after the sharing ended; it is not purged before.
- The bytes of a project's files are stored twice while it is prepared.
- Another member's name at a change or a task is lost with the return.
- A view that was changed in the shared time keeps the change and not the conditions it lost on the way into the space. A stored day of a series
  that had neither a project nor a parent keeps the project it was given.

## Actor and model

Actor: claude-delegated-by-david, in thr_nam7n4fs9r under the owner's instruction of 2026-12-25 ("Technická rozhodnutí dělej dál sám").
Model: claude-opus-5-6. Date: 2026-12-25.
