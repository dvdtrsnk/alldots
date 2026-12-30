package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.InboxItemRefusal
import cz.alldots.app.domain.ChangeKind
import io.ktor.http.ContentType
import io.ktor.http.HttpMethod
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/** A path whose `DELETE` removes the item itself, not something of it. */
private val DELETES_ITEM = Regex("^/api/(?:items|tasks/series|events/series|tasks|events)/[^/?]+$")

/** The writes about one recording or one event's attendance, which [pathItemId] does not read. */
private val RECORDING_OR_ATTENDANCE = Regex("^/api/(?:transcripts|calendar/events)/([^/?]+)")

private const val QUEUE = "queue.json"
private val PAGE_TEXT_PATH = Regex("/api/items/[^/]+/page\\.md")

/**
 * How many writes the server acknowledged the queue remembers, the newest kept: an answer kept before one of them is
 * read again long before that many writes follow it.
 */
internal const val MAX_SETTLED_WRITES = 200

/**
 * One write of the offline set that waits for the server: the request as the repository built it, the id made on the
 * device for what it creates ([newId], `null` when it creates nothing), how often it was sent without an answer the
 * server could act on, when it was queued, and the shared [space] it is for (`null` for the personal tenant).
 * [refusedText] is set for the text of a page.
 *
 * A write of a space on a route that is compared ([ApiRequest.comparedChange]) keeps what its person saw of each
 * property it sets, by key: [before] holds the server's own values and [over] those a screen passed
 * ([ShownValues.over]). A key in neither is unknown. [before] is `null` for a write that is not compared: one of the
 * personal tenant or of another route, a change of an item that names no version, and one an earlier version of the app
 * queued. Neither goes on the wire. A write of the queue moves on at one event only, the acknowledgment of an own change
 * of the item ([KeptQueue.complete]).
 */
@Serializable
internal data class QueuedWrite(
    val id: String,
    val method: String,
    val path: String,
    val query: List<List<String>> = emptyList(),
    val body: String? = null,
    val contentType: String? = null,
    val headers: List<List<String>> = emptyList(),
    val newId: String? = null,
    val attempts: Int = 0,
    val queuedAt: String,
    val space: String? = null,
    val refusedText: RefusedText? = null,
    val before: Map<String, JsonElement>? = null,
    val over: Map<String, JsonElement> = emptyMap(),
    /**
     * The tenant the item of the write is in now when it is not [space]. The write keeps its address: the server takes
     * it on from there.
     */
    val movedTo: MovedTo? = null,
) {
    /** The tenant the write is shown in: where its item is now. */
    val shownIn: String? get() = if (movedTo == null) space else movedTo.space

    fun toRequest(): ApiRequest = ApiRequest(
        method = HttpMethod.parse(method),
        path = path,
        query = query.mapNotNull { pair -> if (pair.size == 2) pair[0] to pair[1] else null },
        body = body,
        extraHeaders = headers.mapNotNull { pair -> if (pair.size == 2) pair[0] to pair[1] else null },
        bodyContentType = contentType?.let(ContentType::parse) ?: ContentType.Application.Json,
        space = space,
    )

    /**
     * Whether this is the text of a page. It is queued only when the person sends a refused one again: a save of a
     * page waits in the page itself ([OfflinePages]), so it has no [QueuedRoute].
     */
    fun isPageText(): Boolean = method == HttpMethod.Put.value && PAGE_TEXT_PATH.matches(path)

    /** [this] write without what its person saw, still one that is compared if it was. */
    fun withoutSeen(): QueuedWrite = copy(before = before?.let { emptyMap() }, over = emptyMap())

    companion object {
        fun of(id: String, request: ApiRequest, newId: String?, queuedAt: String) = QueuedWrite(
            id = id,
            method = request.method.value,
            path = request.path,
            query = request.query.map { (name, value) -> listOf(name, value) },
            body = request.body,
            contentType = request.bodyContentType.toString(),
            headers = request.extraHeaders.map { (name, value) -> listOf(name, value) },
            newId = newId,
            queuedAt = queuedAt,
            space = request.space,
        )
    }
}

/**
 * What a refused text of a page keeps besides its request: the server's text it was written against ([base]), and its
 * place in the order the texts were refused in ([order]), which sending it again does not change. [base] is `null` once
 * a later text of the page was saved: a writer that goes on from that one merges against it. [recordedBase] stays, and
 * tells which lines the person wrote themselves.
 */
@Serializable
internal data class RefusedText(val base: String?, val order: Long, val recordedBase: String? = null)

/**
 * A queued write the server acknowledged, as the [seq]-th acknowledged write of the account: the answers kept from
 * requests that went out before it ([KeptAnswer.acknowledged] below [seq]) still show it ([QueuedViews]), so what a
 * screen shows does not step back to before the write until the screen reads the server again. [stored] is what the
 * server stored for it, by property key ([ApiRequest.storedValues]): what the person saw once it was acknowledged, empty
 * for a write the personal tenant answered. What that tenant stored is [personal], which only the comparison of a change
 * whose item was shared reads ([Acknowledged]).
 * [against] and [version] are the versions of the item it was written to and left, for a write of a space that names one.
 * [left] is the version it left in either tenant, `null` when the item may hold there what another member wrote
 * ([ApiRequest.versionLeft]). [found] are the keys the server held as sent before the write reached it
 * ([ValueComparison.foundSet]). What the person saw before it is not kept with it.
 */
@Serializable
internal data class SettledWrite(
    val write: QueuedWrite,
    val seq: Long,
    val stored: Map<String, JsonElement> = emptyMap(),
    val against: String? = null,
    val version: String? = null,
    val left: String? = null,
    val personal: Map<String, JsonElement> = emptyMap(),
    val found: Set<String> = emptySet(),
)

/**
 * What the answer to a write tells of its item, as [SettledWrite] keeps it: the tenant it moved to, and what is stored of
 * it.
 */
internal data class StoredAnswer(
    val values: Map<String, JsonElement> = emptyMap(),
    val against: String? = null,
    val version: String? = null,
    val movedTo: MovedTo? = null,
    val left: String? = null,
    val personal: Map<String, JsonElement> = emptyMap(),
)

/**
 * A queued write, or a save of a page that was never queued, that the server refused: the route, why, and when it was
 * dropped; the write itself ([write], whose id names the failure), so it can be sent once more, what the item it was
 * made to is called ([title]) and what it did ([change]), as far as the device knew them when it was dropped.
 * [inboxItem] is set for a change of a captured Inbox item that was refused over its card in a space. [replaced] holds
 * the server's values that a change of a space did not replace, by property key, as another member had written them
 * ([ValueComparison.replaced]), and [values] says them beside those of the change, for the list of refused changes.
 *
 * A text of a page that cannot be sent any more has no [write]: [text] is what the person wrote of it and [named] names
 * the page, so it is listed once however often it is found.
 */
@Serializable
internal data class QueuedWriteFailure(
    val route: String,
    val kind: FailureKind,
    val at: String,
    val write: QueuedWrite? = null,
    val title: String? = null,
    val change: ChangeKind = ChangeKind.OTHER,
    val inboxItem: InboxItemRefusal? = null,
    val replaced: Map<String, JsonElement> = emptyMap(),
    val values: List<KeptRefusedValue> = emptyList(),
    val text: String? = null,
    val named: String? = null,
) {
    /** What names the failure: the id of its write, the page of a text without one, or else its time. */
    val id: String get() = write?.id ?: named ?: at

    /** The lines the person wrote that the failure holds, to be shown with it; `null` for none. */
    fun writtenText(): String? = text ?: write?.takeIf { it.isPageText() }?.let { refused ->
        refused.refusedText?.let { writtenBeyond(it.recordedBase, refused.body.orEmpty()) }
    }?.takeIf { it.isNotBlank() }
}

/** What the queue of an account holds at one moment. */
internal data class QueueState(
    val writes: List<QueuedWrite>,
    /** Server id of each id made on the device whose write the server answered. */
    val ids: Map<String, String>,
    /** The ids made on the device whose write was dropped, with why it was dropped. */
    val dropped: Map<String, FailureKind>,
    val failures: List<QueuedWriteFailure>,
    /** The newest writes the server acknowledged, oldest first, at most [MAX_SETTLED_WRITES]. */
    val settled: List<SettledWrite> = emptyList(),
    /** How many writes the server acknowledged so far, the count that numbers each of [settled]. */
    val acknowledged: Long = 0,
) {
    /** The texts of pages listed as refused or waiting to be sent again. */
    private val pageTexts: List<QueuedWrite>
        get() = (failures.mapNotNull { it.write } + writes).filter { it.isPageText() }

    /** The place of the next refused text of a page ([RefusedText.order]). */
    val nextTextOrder: Long get() = (pageTexts.mapNotNull { it.refusedText?.order }.maxOrNull() ?: 0) + 1

    /**
     * This queue with [failure] recorded last. One recorded under the same id stays as it was. A page has one recorded
     * text, the newest: a text takes the place of an older one, and one sent again that is refused after a newer text
     * is not recorded.
     */
    fun recording(failure: QueuedWriteFailure): QueueState {
        val same = failure.named?.let { name -> failures.firstOrNull { it.named == name } }
        val text = failure.write?.takeIf { it.isPageText() }
        val listed = failures.filter { text != null && it.write?.path == text.path && it.write.shownIn == text.shownIn }
        val order = text?.refusedText?.order ?: 0
        val overtaken = listed.any { (it.write?.refusedText?.order ?: 0) > order }
        return when {
            same != null -> appending(same, failure.text.orEmpty())
            overtaken || failures.any { it.id == failure.id } -> this
            else -> copy(failures = failures - listed.toSet() + failure)
        }
    }

    /** This queue with the lines of [text] that [listed] lacks added to it. */
    private fun appending(listed: QueuedWriteFailure, text: String): QueueState {
        val lacking = writtenBeyond(listed.text, text)
        if (lacking.isBlank()) return this
        val longer = listed.copy(text = listOfNotNull(listed.text, lacking).joinToString("\n"))
        return copy(failures = failures.map { if (it === listed) longer else it })
    }

    /**
     * The server's text of the page at [path] in [space] at the version [etag], known from a refused text that was
     * written against it.
     */
    fun textRefusedAgainst(path: String, space: String?, etag: String): String? = pageTexts.firstOrNull { write ->
        write.path == path && write.shownIn == space && listOf("If-Match", etag) in write.headers
    }?.refusedText?.base
}

private val EMPTY_QUEUE = QueueState(emptyList(), emptyMap(), emptyMap(), emptyList())

/**
 * The queue of the account in `<account>/queue.json`: the waiting writes in the order they were made, the server ids
 * of the ids made on the device, the dropped ids and the failures. It is read once per account and written whole
 * after every change, so a reader finds the queue before a change or after it, never a part
 * (docs/adr/2026-11-23-mobile-writes-wait-in-an-ordered-queue-without-a-connection.md). A file that cannot be decoded,
 * or names another version or account, reads as an empty queue.
 */
@Suppress("TooManyFunctions") // The one owner of the queue file: each way it changes is a function.
internal class KeptQueue(private val store: OfflineStore) {
    private var held: QueueState? = null

    /** Whether the last write of the queue file failed, so the file does not hold what memory does. */
    var unwritten = false
        private set

    /** The queue of [account]; `null` when the account's session ended. */
    suspend fun state(account: String): QueueState? = store.using(account, keeping = false) { load(account) }

    /**
     * Appends [write] at the end. A write of a space that is compared gets what its person saw ([SeenValues]), for which
     * the screen passed [shown], under the same hold of the store's lock.
     */
    suspend fun append(account: String, write: QueuedWrite, shown: ShownValues? = null): QueueState? = change(account) {
        val placed = placed(write, it.ids)
        val space = placed.shownIn
        if (placed.space == null && space == null) return@change it.copy(writes = it.writes + placed)
        space?.let { joined -> store.spaces.note(account, joined) }
        val seen = SeenValues(it) { item -> store.answers.naming(account, item, space) }
        it.copy(writes = it.writes + seen.of(placed, shown))
    }

    /** [write] shown where its item, or a target of what it creates, is known to be now. */
    private fun placed(write: QueuedWrite, ids: Map<String, String>): QueuedWrite {
        // `null` is the personal tenant, so it cannot also stand for "nothing moved".
        val moved = write.subjects(ids).ifEmpty { listOf("") }
            .map { MovedTo(store.moves.tenantOf(it, write.shownIn)) }
            .firstOrNull { it.space != write.shownIn }
        return if (moved == null) write else write.copy(movedTo = moved)
    }

    /**
     * Shows every waiting, refused and acknowledged write of the item [itemId] that is shown in [from] in [to].
     * Called with the store's lock held.
     */
    fun moved(account: String, itemId: String, from: String?, to: String?): QueueState =
        relocated(account, to) { queued -> { write -> write.shownIn == from && itemId in write.subjects(queued.ids) } }

    /** As [moved], for every write shown in the space [space]. */
    fun returned(account: String, space: String, to: String?): QueueState =
        relocated(account, to) { { write -> write.shownIn == space } }

    private fun relocated(
        account: String,
        to: String?,
        moving: (QueueState) -> (QueuedWrite) -> Boolean,
    ): QueueState {
        val moves = moving(load(account))
        fun there(write: QueuedWrite) = if (moves(write)) write.copy(movedTo = MovedTo(to)) else write
        val next = edited(account) { state ->
            state.copy(
                writes = state.writes.map(::there),
                failures = state.failures.map { it.copy(write = it.write?.let(::there)) },
                settled = state.settled.map { it.copy(write = there(it.write)) },
            )
        }
        if (to != null && next.writes.any { it.shownIn == to }) store.spaces.note(account, to)
        return next
    }

    /** The server's id of an item a write shown in [space] is about, the oldest first; `null` when none names one. */
    fun itemShownIn(account: String, space: String): String? {
        val state = load(account)
        val unmade = unmadeIn(state)
        return (state.settled.map { it.write } + state.writes).filter { it.shownIn == space }
            .firstNotNullOfOrNull { write -> write.subjects(state.ids).firstOrNull { isServerId(it) && it !in unmade } }
    }

    /** The ids the device made up for items the server has not created yet. Called with the store's lock held. */
    fun unmade(account: String): Set<String> = unmadeIn(load(account))

    /**
     * Every id the device made up: of an item not created yet, of a created one and of one whose create was dropped,
     * under each of which a page may still be kept. The server knows none of them. Called with the store's lock held.
     */
    fun madeUp(account: String): Set<String> =
        load(account).let { state ->
            state.writes.mapNotNullTo(HashSet()) { it.newId } + state.ids.keys + state.dropped.keys
        }

    private fun unmadeIn(state: QueueState): Set<String> =
        state.writes.mapNotNull { it.newId }.filterNot { it in state.ids }.toSet()

    /** Whether a waiting or acknowledged write deletes the item [itemId]. Called with the store's lock held. */
    fun deletes(account: String, itemId: String): Boolean {
        val state = load(account)
        return (state.writes + state.settled.map { it.write }).any {
            it.method == HttpMethod.Delete.value && DELETES_ITEM.matches(it.path) && itemId in it.subjects(state.ids)
        }
    }

    /**
     * Forgets the acknowledged writes made to the item [itemId] shown in [space], and answers whether there was one:
     * what they and their answers hold of it must not stay. Called with the store's lock held.
     */
    fun forgetSettled(account: String, itemId: String, space: String?): Boolean {
        val state = load(account)
        val (gone, kept) = state.settled.partition { settled ->
            val write = settled.write
            val subject = pathItemId(write.path) ?: RECORDING_OR_ATTENDANCE.find(write.path)?.groupValues?.get(1)
                ?: write.newId
            write.shownIn == space && (state.ids[subject] ?: subject) == itemId
        }
        if (gone.isNotEmpty()) edited(account) { it.copy(settled = kept) }
        return gone.isNotEmpty()
    }

    /** Records [failure]; called with the store's lock held. */
    fun record(account: String, failure: QueuedWriteFailure): QueueState = edited(account) { it.recording(failure) }

    /** What the device last knew of the properties of the item [itemId] of [space] ([SeenValues.lastKnown]). */
    suspend fun lastKnown(account: String, itemId: String, space: String): JsonObject? =
        store.using(account, keeping = false) {
            SeenValues(load(account)) { item -> store.answers.naming(account, item, space) }.lastKnown(itemId, space)
        }

    /**
     * Removes the answered [write] and remembers it as acknowledged; [serverId] is the server's id of what it created.
     * When a write that created something gets an answer naming no id, the writes naming the id made for it are dropped
     * as unreadable, and it is not remembered. Nor is a write of a space that is no longer queued: the space was lost
     * while it was sent ([dropSpace]).
     *
     * [stored] is what the server stored for the write. It takes the place of what the person saw in every
     * change of the same item that waits, for the keys this one wrote: they made those changes over their own value.
     * The version named by a waiting change of a key they saw no value of moves with it ([seenAfter]). Nothing else
     * moves what a waiting change has, so a value another member writes meanwhile is found. A key of [unseen], which
     * the server held already against what the person saw ([ValueComparison.foundSet]), keeps what they saw.
     */
    suspend fun complete(
        account: String,
        write: QueuedWrite,
        serverId: String?,
        stored: StoredAnswer = StoredAnswer(),
        unseen: Set<String> = emptySet(),
    ): QueueState? = change(account) {
        val made = write.newId
        val seq = it.acknowledged + 1
        val lost = it.writes.none { queued -> queued.id == write.id }
        val settles = !lost && (made == null || serverId != null)
        val ids = if (made != null && serverId != null) it.ids + (made to serverId) else it.ids
        val answered = write.withoutSeen().copy(movedTo = stored.movedTo)
        val settled = SettledWrite(
            write = answered,
            seq = seq,
            stored = stored.values,
            against = stored.against,
            version = stored.version,
            left = stored.left,
            personal = stored.personal,
            found = unseen,
        )
        // A write that names what this one created is shown where that is.
        val waiting = it.writes.filterNot { queued -> queued.id == write.id }.map { queued -> placed(queued, ids) }
        it.copy(
            writes = if (settles) waiting.map { queued -> queued.seenAfter(settled, ids, unseen) } else waiting,
            settled = if (settles) (it.settled + settled).takeLast(MAX_SETTLED_WRITES) else it.settled,
            acknowledged = seq,
            ids = ids,
            dropped = if (made != null && serverId == null) {
                it.dropped + (made to FailureKind.INVALID_DATA)
            } else {
                it.dropped
            },
        )
    }

    /**
     * Removes the refused [write] and records [failure]; what it would have created is dropped with it. The text of a
     * page that is no longer queued is not recorded: its space was lost while it was sent ([dropSpace]). Nor are the
     * values of the space that any other write of it kept. Without [record] nothing is listed: the caller of the write
     * takes the refusal.
     */
    suspend fun drop(
        account: String,
        write: QueuedWrite,
        failure: QueuedWriteFailure,
        record: Boolean = true,
    ): QueueState? =
        change(account) {
            val current = it.writes.firstOrNull { queued -> queued.id == write.id }
            val lost = write.isPageText() && current == null
            val dropped = if (write.newId != null) it.dropped + (write.newId to failure.kind) else it.dropped
            val next = it.copy(writes = it.writes.filterNot { queued -> queued.id == write.id }, dropped = dropped)
            // The text may have been overtaken while it was sent ([textSaved]), which only the queued write knows.
            val kept = failure.write?.let { refused ->
                refused.copy(refusedText = current?.refusedText, movedTo = current?.movedTo ?: refused.movedTo)
            }
            val refused = failure.copy(write = kept)
            val spaceLost = write.space != null && current == null
            if (lost || !record) next else next.recording(if (spaceLost) refused.withoutValues() else refused)
        }

    /**
     * Lists [failure], the refusal of a write that already left the queue; without any value of its space where that
     * was [lostSpace].
     */
    suspend fun list(account: String, failure: QueuedWriteFailure, lostSpace: Boolean): QueueState? =
        change(account) { it.recording(if (lostSpace) failure.withoutValues() else failure) }

    /**
     * A later text of the page at [path] in [space] was saved, so no refused text of it tells what a writer goes on from
     * ([QueueState.textRefusedAgainst]). The refused texts stay as they are listed or wait. Called with the store's lock
     * held.
     */
    fun textSaved(account: String, path: String, space: String?) {
        fun overtaken(write: QueuedWrite) =
            write.isPageText() && write.path == path && write.shownIn == space && write.refusedText?.base != null

        fun withoutBase(write: QueuedWrite) =
            if (overtaken(write)) write.copy(refusedText = write.refusedText?.copy(base = null)) else write

        val state = load(account)
        if ((state.writes + state.failures.mapNotNull { it.write }).none(::overtaken)) return
        edited(account) {
            it.copy(
                writes = it.writes.map(::withoutBase),
                failures = it.failures.map { failure -> failure.copy(write = failure.write?.let(::withoutBase)) },
            )
        }
    }

    /**
     * Records [failure], the text of the page of [itemId] in [space] that the server refused against its text [base],
     * in place of the text of that page recorded before it, and takes the text out of the page; `null` when the page
     * is not kept any more, as when its space was lost, and nothing is recorded. Both happen under one hold of the
     * store's lock.
     */
    suspend fun refusePageText(
        account: String,
        itemId: String,
        space: String?,
        base: String?,
        failure: QueuedWriteFailure,
    ): QueueState? = store.using(account, keeping = true) {
        store.pages.withoutLocalText(account, itemId, space) {
            edited(account) {
                val write = failure.write?.copy(refusedText = RefusedText(base, it.nextTextOrder, base))
                it.recording(failure.copy(write = write))
            }
        }
    }

    /**
     * Forgets the acknowledged writes of the space [space] and removes every write that waits for it. No value of the
     * space stays with a change that was refused, or is by this. Each removed write is recorded as refused with [kind],
     * at [at]; what they would have created is dropped with them. A text of a page, waiting or refused, becomes the
     * lines the person wrote of it, listed with those of [texts], the ones of its kept pages. A write of [answered],
     * whose caller takes the refusal, is removed without a record. Returns the queue after
     * it and the ids of the writes removed. Called with the store's lock held.
     */
    fun dropSpace(
        account: String,
        space: String,
        kind: FailureKind,
        at: String,
        texts: List<QueuedWriteFailure> = emptyList(),
        answered: Set<String> = emptySet(),
    ): Pair<QueueState, List<String>> {
        var removed = emptyList<String>()
        val next = edited(account) { state ->
            val doomed = state.writes.filter { it.shownIn == space }
            removed = doomed.map { it.id }
            val refusedTexts = state.failures.filter { it.write?.shownIn == space && it.write.isPageText() }
            val written = (refusedTexts.mapNotNull { it.write } + doomed.filter { it.isPageText() })
                .mapNotNull { it.lostLines(at) }
            val remaining = state.copy(
                writes = state.writes - doomed.toSet(),
                dropped = state.dropped + doomed.mapNotNull { write -> write.newId?.let { it to kind } },
                settled = state.settled.filterNot { it.write.shownIn == space },
                failures = (state.failures - refusedTexts.toSet())
                    .map { if (it.write?.shownIn == space) it.withoutValues() else it } +
                    doomed.filterNot { it.isPageText() || it.id in answered }.map { it.lost(kind, at) },
            )
            (written + texts).fold(remaining) { queue, failure -> queue.recording(failure) }
        }
        return next to removed
    }

    /** Counts one more attempt of [write] that the server could not act on. */
    suspend fun attempted(account: String, write: QueuedWrite): QueueState? = change(account) { state ->
        state.copy(
            writes = state.writes.map { queued ->
                if (queued.id == write.id) queued.copy(attempts = queued.attempts + 1) else queued
            },
        )
    }

    /** Forgets the recorded failure [id], or without an id every one; the queue as it was when there is no such one. */
    suspend fun forgetFailures(account: String, id: String? = null): QueueState? = change(account) { state ->
        state.copy(failures = if (id == null) emptyList() else state.failures.filterNot { it.id == id })
    }

    /**
     * Appends the write of the failure [id] once more, made again at [at] with no attempt counted, and forgets the
     * failure; what it creates is no longer dropped, so a write naming it that is queued after it is sent. The queue as
     * it was when there is no such failure or it kept no write. A compared write replaces what the person was shown: the
     * server's values it did not replace ([QueuedWriteFailure.replaced]) become what they saw, and it names no version,
     * so it is compared with the item before it goes out and is refused again when a third value came since.
     */
    suspend fun retry(account: String, id: String, at: String): QueueState? = change(account) { state ->
        val failure = state.failures.firstOrNull { it.id == id }
        val write = failure?.write ?: return@change state
        state.copy(
            writes = state.writes + write.seeing(failure.replaced).copy(attempts = 0, queuedAt = at),
            failures = state.failures.filterNot { it.id == id },
            dropped = write.newId?.let { state.dropped - it } ?: state.dropped,
        )
    }

    /** The queue of [account] for a caller that holds the store's lock. */
    fun stateNow(account: String): QueueState = load(account)

    /** Forgets what is held in memory; called by the store, with its lock held, when the account changes or ends. */
    fun reset() {
        held = null
    }

    /**
     * Applies [edit] in memory and writes the queue. A failed write leaves the file before it: the queue in memory goes
     * on, and after a restart a write the file still holds is sent again, which every queued route tolerates. The text
     * of a page sent again so is refused as stale, and listed, when the server took it the first time.
     */
    private suspend fun change(account: String, edit: (QueueState) -> QueueState): QueueState? =
        store.using(account, keeping = true) { edited(account, edit) }

    /** [change] for a caller that holds the store's lock. */
    private fun edited(account: String, edit: (QueueState) -> QueueState): QueueState {
        val next = edit(load(account))
        held = next
        val file = QueueFile(
            OFFLINE_FILE_VERSION,
            account,
            next.writes,
            next.ids,
            next.dropped,
            next.failures,
            next.settled,
            next.acknowledged,
        )
        unwritten = !store.write(store.queuePath(account), store.json.encodeToString(QueueFile.serializer(), file))
        return next
    }

    private fun load(account: String): QueueState {
        held?.let { return it }
        val file = readCacheFile(store.queuePath(account))?.let { text ->
            decodeQueueOrNull { store.json.decodeFromString(QueueFile.serializer(), text) }
        }
        val state = if (file != null && file.version == OFFLINE_FILE_VERSION && file.account == account) {
            QueueState(file.writes, file.ids, file.dropped, file.failures, file.settled, file.acknowledged)
        } else {
            EMPTY_QUEUE
        }
        held = state
        return state
    }
}

/** The failure of [this] write of a space that is lost, refused with [kind] at [at]. */
private fun QueuedWrite.lost(kind: FailureKind, at: String): QueuedWriteFailure {
    val route = QueuedRoute.of(HttpMethod.parse(method), path)
    return QueuedWriteFailure(
        route = route?.template ?: method,
        kind = kind,
        at = at,
        write = withoutSeen(),
        change = route?.change ?: ChangeKind.OTHER,
    )
}

/**
 * [this] failure without any value of its space: the title of the item, what the person saw and what was not replaced.
 */
private fun QueuedWriteFailure.withoutValues() =
    copy(write = write?.withoutSeen(), title = null, replaced = emptyMap(), values = emptyList())

private fun OfflineStore.queuePath(account: String) = "$root/$account/$QUEUE"

private inline fun <T> decodeQueueOrNull(decode: () -> T): T? = try {
    decode()
} catch (_: SerializationException) {
    null
} catch (_: IllegalArgumentException) {
    null
}

@Serializable
private data class QueueFile(
    val version: Int,
    val account: String,
    val writes: List<QueuedWrite> = emptyList(),
    val ids: Map<String, String> = emptyMap(),
    val dropped: Map<String, FailureKind> = emptyMap(),
    val failures: List<QueuedWriteFailure> = emptyList(),
    val settled: List<SettledWrite> = emptyList(),
    val acknowledged: Long = 0,
)

/** Why a write naming an id made for a dropped write is dropped too: the failure of that write, or `null`. */
internal fun QueueState.droppedNamedBy(write: QueuedWrite): FailureKind? {
    val text = write.text()
    return dropped.entries.firstOrNull { (id, _) -> id in text }?.value
}

/**
 * Whether [this] is a `PATCH /api/items/:id` that names the version it was made against, or another write of a space
 * that names what it replaces.
 */
internal fun ApiRequest.isVersionedPatch(): Boolean = isConditional() ||
    (QueuedRoute.of(method, path) == QueuedRoute.PATCH_ITEM && parseObject(body)?.get("ifVersion") != null)

/** The id the server gave what [request] created: `itemId` for a diary period's page, else `id`. */
internal fun createdId(request: ApiRequest, body: String): String? {
    val field = if (QueuedRoute.of(request.method, request.path) == QueuedRoute.PERIOD_PAGE) "itemId" else "id"
    return (parseObject(body)?.get(field) as? JsonPrimitive)?.takeIf { it.isString }?.content
}

/** The JSON object [body] with `ifVersion` set to [version], or `null` when [body] is not one. */
internal fun withVersion(body: String, version: String): String? =
    parseObject(body)?.let { JsonObject(it + ("ifVersion" to JsonPrimitive(version))).toString() }

/** Everything of a queued write that is sent and can name an id made on the device. */
private fun QueuedWrite.text(): String = buildString {
    append(path)
    query.forEach { pair -> pair.forEach(::append) }
    append(body.orEmpty())
}

private fun parseObject(text: String?): JsonObject? = text?.let {
    decodeQueueOrNull { ApiJson.parseToJsonElement(it) as? JsonObject }
}
