package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.PageDocument
import cz.alldots.app.domain.PageWrite
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.note.NoteMerge
import io.ktor.http.ContentType
import io.ktor.http.HttpMethod
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException

/** How often a write of a page merges with what changed elsewhere before it answers [PageWrite.Conflict]. */
internal const val MAX_PAGE_MERGE_ROUNDS = 3

private const val PAGES = "pages"
private const val FORBIDDEN_STATUS = 403
private const val NOT_FOUND_STATUS = 404
private const val CONFLICT_STATUS = 409
private const val PRECONDITION_FAILED_STATUS = 412

/** How many merged pages wait for a slow collector of [OfflinePages.changed] before the oldest is dropped. */
private const val WAITING_PAGE_CHANGES = 16
private val MARKDOWN = ContentType.parse("text/markdown; charset=utf-8")

/**
 * A note page kept on the device: what the server last held ([base] with its [etag], `null` when the device never
 * read it) and what the person wrote since that the server does not hold yet ([local]). A page of a shared space names
 * it in [space], and is another page than the personal one of the same item id.
 */
internal data class KeptPage(
    val itemId: String,
    val base: String?,
    val etag: String?,
    val local: String?,
    val space: String? = null,
) {
    /** What the editor shows: the local text when there is one, else the base, with the base and its version. */
    fun document(): PageDocument = PageDocument(local ?: base.orEmpty(), etag.orEmpty(), onServer = base.orEmpty())
}

/**
 * The note pages of the account, one file per page under `<account>/pages/`, named by a 64-bit FNV-1a hash of its item
 * id and repeating the id, the account and a version; a file of another version or account, or one that cannot be
 * decoded, reads as nothing and is deleted, and one naming another item reads as nothing
 * (docs/adr/2026-11-23-note-edits-merge-three-ways-and-wait-on-the-device.md).
 */
@Suppress("TooManyFunctions") // The one owner of the kept page files: each way it changes them is a function.
internal class KeptPages(private val store: OfflineStore) {
    suspend fun page(account: String, itemId: String, space: String?): KeptPage? =
        store.using(account, keeping = false) {
            read(account, keptFileName(space, itemId))?.takeIf { it.itemId == itemId && it.space == space }
        }

    /**
     * Keeps [page]. With [clears], the [OfflineStore.clearedOf] the request that read it went out under, a page read
     * from the server is not kept when the answers were cleared or its space was lost since: it may hold what that
     * removed. A page kept for the item [from], the id the device made for the item of [page], is removed with it.
     */
    suspend fun keep(account: String, page: KeptPage, clears: Long? = null, from: String = page.itemId) {
        store.using(account, keeping = true) {
            if (clears != null && clears != store.clearedOf(page.space)) return@using
            page.space?.let { store.spaces.note(account, it) }
            write(account, page)
            if (from != page.itemId) deleteCachePath(store.pageFile(account, keptFileName(page.space, from)))
        }
    }

    /**
     * Keeps [page] in place of the page kept for the item [from], which is its item, or the id the device made for it.
     * Nothing is kept when that page is not kept any more, as when its space was lost since it was read. Otherwise
     * [then] runs under the same hold of the store's lock.
     */
    suspend fun replace(account: String, page: KeptPage, from: String = page.itemId, then: () -> Unit = {}) {
        store.using(account, keeping = true) {
            val name = keptFileName(page.space, from)
            if (read(account, name) == null) return@using
            write(account, page)
            if (from != page.itemId) deleteCachePath(store.pageFile(account, name))
            then()
        }
    }

    /**
     * The page of [itemId] in [space] as the server last held it, for a text of it that was refused: [record] runs
     * first and the local text is removed after it. `null`, without running [record], when no page is kept, as when the
     * space was lost meanwhile. Called with the store's lock held.
     */
    fun <T> withoutLocalText(account: String, itemId: String, space: String?, record: () -> T): T? {
        val page = read(account, keptFileName(space, itemId))?.takeIf { it.itemId == itemId && it.space == space }
        return page?.let { record().also { write(account, page.copy(local = null)) } }
    }

    suspend fun forget(account: String, itemId: String, space: String?) {
        store.using(account, keeping = false) { deleteCachePath(store.pageFile(account, keptFileName(space, itemId))) }
    }

    /**
     * Removes every page kept for the space [space], the ones with a local text included; called with the store's lock
     * held.
     */
    fun forgetSpace(account: String, space: String) {
        val prefix = spaceFilePrefix(space)
        listCacheDirectory("${store.root}/$account/$PAGES").filter { it.startsWith(prefix) }
            .forEach { deleteCachePath(store.pageFile(account, it)) }
    }

    /** The pages with a local text the server does not hold yet, each with that text. */
    suspend fun waiting(account: String): List<Pair<KeptPage, String>> = store.using(account, keeping = false) {
        listCacheDirectory("${store.root}/$account/$PAGES").mapNotNull { name -> read(account, name) }
            .mapNotNull { page -> page.local?.let { page to it } }
    }.orEmpty()

    /**
     * Removes the pages of every account that the server holds as the device does: those without a local text. A page
     * with a local text keeps it, as the person wrote it and the server does not have it yet. Called with the store's
     * lock held, by [OfflineStore.clearAnswers].
     */
    fun removeServerCopies() {
        listCacheDirectory(store.root).forEach { account ->
            listCacheDirectory("${store.root}/$account/$PAGES").forEach { name ->
                if (read(account, name)?.local == null) deleteCachePath(store.pageFile(account, name))
            }
        }
    }

    private fun write(account: String, page: KeptPage) {
        val file =
            KeptPageFile(OFFLINE_FILE_VERSION, account, page.itemId, page.base, page.etag, page.local, page.space)
        val text = store.json.encodeToString(KeptPageFile.serializer(), file)
        writeCacheFile(store.pageFile(account, keptFileName(page.space, page.itemId)), text)
    }

    private fun read(account: String, name: String): KeptPage? {
        val path = store.pageFile(account, name)
        val text = readCacheFile(path) ?: return null
        val file = decoded(text)?.takeIf { it.version == OFFLINE_FILE_VERSION && it.account == account }
        if (file == null) deleteCachePath(path)
        return file?.let { KeptPage(it.itemId, it.base, it.etag, it.local, it.space) }
    }

    /** The file [text] holds, or `null` when it is not one: a file of another version, or a damaged one. */
    private fun decoded(text: String): KeptPageFile? = try {
        store.json.decodeFromString(KeptPageFile.serializer(), text)
    } catch (_: SerializationException) {
        null
    } catch (_: IllegalArgumentException) {
        null
    }
}

private fun OfflineStore.pageFile(account: String, name: String) = "$root/$account/$PAGES/$name"

@Serializable
private data class KeptPageFile(
    val version: Int,
    val account: String,
    val itemId: String,
    val base: String? = null,
    val etag: String? = null,
    val local: String? = null,
    val space: String? = null,
)

/**
 * Note pages read and written through the device (docs/adr/2026-11-23-note-edits-merge-three-ways-and-wait-on-the-
 * device.md), one at a time for every window of the process that shares the layer, so a write in the background and
 * the write of a window never interleave.
 *
 * A read returns the kept page without a request while no change signal came since it was kept, and without a
 * connection; otherwise it reads the server, which becomes the base, unless a local text waits, which is written
 * first. While the app modules are not loaded ([UnloadedAppModules]) the server's copy of the page of an item in an
 * app module's database is not returned, and the read goes to the server alone. A write names the Markdown it was edited from: when the device holds another text of the page by then (a
 * write in the background or from another window came meanwhile), the write is merged three ways with that text
 * first. The text is kept, then written as [PageSync] describes. A page of an item the device created and the server
 * has not answered yet waits for the server's id; the queue's map of ids names it afterwards. [changed] emits the
 * item id of every page whose write merged, so every window showing it reads it again.
 */
class OfflinePages internal constructor(
    private val store: OfflineStore,
    private val state: LayerState,
    refuse: suspend (account: String, page: KeptPage, request: ApiRequest) -> Unit,
    private val sender: () -> QueueSender?,
) {
    private val lock = Mutex()
    private val sync = PageSync(store, state, refuse)
    private val unloaded = UnloadedAppModules(store)
    private val mutableChanged = MutableSharedFlow<String>(
        extraBufferCapacity = WAITING_PAGE_CHANGES,
        onBufferOverflow = BufferOverflow.DROP_OLDEST,
    )

    /** The item id of each page whose write merged with what changed elsewhere. */
    val changed: Flow<String> = mutableChanged.asSharedFlow()

    internal suspend fun read(itemId: String, space: String?): RepositoryResult<PageDocument> = lock.withLock {
        val sender = sender()
        val account = sender?.account() ?: return@withLock RepositoryResult.Failure(FailureKind.UNAUTHORIZED)
        val queued = store.queue.state(account)
        val target = queued.serverIdOf(itemId)
        // Taken before the page is read. Until the first list of the app modules is loaded the server's copy of a page
        // of an item in an app module's database is not answered from the device, as its other reads are not; a page
        // with a local text is what the person wrote and is.
        // Adopting the kept list opens the gate for what every window shows, so they are told.
        val offline = state.locked { state.connectivity.offline }
        if (offline && unloaded.adoptKept(account)) state.tellWindows()
        val gate = if (space == null) unloaded.gate(account) else null
        val kept = (store.pages.page(account, target, space) ?: store.pages.page(account, itemId, space))
            ?.takeUnless { page -> page.local == null && gate?.holdsBackPage(target, itemId) == true }
        val served = state.locked {
            state.connectivity.offline || state.freshness.isFresh(account, readOf(target, space).key())
        }
        when {
            kept != null && served -> RepositoryResult.Content(kept.document())
            queued.waitsFor(target) -> RepositoryResult.Content(kept?.document() ?: PageDocument("", ""))
            kept?.local != null ->
                writtenFirst(PageWriting(account, sender, kept.local), moved(account, kept, target), itemId)
            else -> sync.fetched(account, target, kept, sender, space)
        }
    }

    internal suspend fun write(
        itemId: String,
        markdown: String,
        etag: String,
        base: String,
        space: String?,
    ): RepositoryResult<PageWrite> = lock.withLock {
        val sender = sender()
        val account = sender?.account() ?: return@withLock RepositoryResult.Failure(FailureKind.UNAUTHORIZED)
        val queued = store.queue.state(account)
        val target = queued.serverIdOf(itemId)
        val kept = store.pages.page(account, target, space) ?: store.pages.page(account, itemId, space)
        val current = kept?.let { it.local ?: it.base }
        // The writer may have edited on from a text that was refused and left the page. Against that text a merge would
        // take what the writer typed before for something deleted elsewhere, so it goes against the server's text.
        val served = queued?.takeIf { kept?.local == null }?.textRefusedAgainst(readOf(target, space).path, space, etag)
        val from = served ?: base
        val text = if (current == null || current == from) markdown else NoteMerge.merge(from, markdown, current)
        val fresh = KeptPage(target, base.takeIf { etag.isNotEmpty() }, etag.takeIf { it.isNotEmpty() }, null, space)
        val page = (kept ?: fresh).copy(itemId = target, local = text)
        store.pages.keep(account, page, from = kept?.itemId ?: target)
        val written = if (queued.waitsFor(target)) {
            sync.held(account, page, text, markdown)
        } else {
            sync.push(PageWriting(account, sender, markdown), page, text)
        }
        told(itemId, target, written)
        written
    }

    /** The local text of the page of [itemId] that the server does not hold yet, or `null`. */
    internal suspend fun localText(itemId: String, space: String?): String? {
        val account = sender()?.account() ?: return null
        val target = store.queue.state(account).serverIdOf(itemId)
        return (store.pages.page(account, target, space) ?: store.pages.page(account, itemId, space))?.local
    }

    /** The id the device made for the page of the diary [periodPath] (`/api/journal/periods/:type/:period`), if any. */
    internal suspend fun periodItemId(periodPath: String): String? {
        val account = sender()?.account() ?: return null
        val writes = store.queue.state(account)?.writes.orEmpty()
        return writes.firstOrNull { it.path == "$periodPath/doc" && it.newId != null }?.newId
    }

    /**
     * Writes every page with a local text whose item the server knows, with [personalOnly] only those of the personal
     * tenant, telling the windows of each merge. Answers whether a text of them still waits for the server; one the
     * server refused does not.
     */
    internal suspend fun writeWaiting(personalOnly: Boolean = false): Boolean = lock.withLock {
        val sender = sender()
        val account = sender?.account() ?: return@withLock false
        store.pages.waiting(account)
            .filterNot { (page, _) -> personalOnly && page.space != null }
            .map { (page, text) -> waitsAfterWriting(PageWriting(account, sender, text), page) }
            .any { it }
    }

    /** Writes the local text of [page] when the server knows its item; whether it still waits for the server. */
    private suspend fun waitsAfterWriting(writing: PageWriting, page: KeptPage): Boolean {
        val queued = store.queue.state(writing.account)
        val target = queued.serverIdOf(page.itemId)
        if (queued.waitsFor(target)) return true
        val written = sync.push(writing, moved(writing.account, page, target), writing.sent)
        told(page.itemId, target, written)
        val refused = when (written) {
            is RepositoryResult.Content -> written.value is PageWrite.Refused
            is RepositoryResult.Failure -> written.kind != FailureKind.UNAVAILABLE
        }
        return !refused && store.pages.page(writing.account, target, page.space)?.local != null
    }

    /** [page] kept under [target], the server's id of its item, in place of the id the device made for it. */
    private suspend fun moved(account: String, page: KeptPage, target: String): KeptPage {
        if (target == page.itemId) return page
        return page.copy(itemId = target).also { store.pages.replace(account, it, from = page.itemId) }
    }

    /**
     * Writes the local text of [page] before it is read by [itemId], and answers what the device holds of the page
     * afterwards: nothing is kept when the server no longer has the item. A text refused for a viewer has left the page
     * then, and the server's page is read instead.
     */
    private suspend fun writtenFirst(
        writing: PageWriting,
        page: KeptPage,
        itemId: String,
    ): RepositoryResult<PageDocument> {
        val written = sync.push(writing, page, writing.sent)
        told(itemId, page.itemId, written)
        val now = store.pages.page(writing.account, page.itemId, page.space)
            ?: return written as? RepositoryResult.Failure ?: RepositoryResult.Failure(FailureKind.UNAUTHORIZED)
        return if (written is RepositoryResult.Failure && now.local == null) {
            sync.fetched(writing.account, page.itemId, now, writing.sender, page.space)
        } else {
            RepositoryResult.Content(now.document())
        }
    }

    /** Tells every window of a merged page, by the id it was written under and by the server's. */
    private fun told(itemId: String, target: String, written: RepositoryResult<PageWrite>) {
        if (written is RepositoryResult.Content && written.value is PageWrite.Merged) {
            mutableChanged.tryEmit(itemId)
            if (target != itemId) mutableChanged.tryEmit(target)
        }
    }
}

/** A write of a page under way: the account it is kept for, the sender and the Markdown the writer sent. */
private class PageWriting(val account: String, val sender: QueueSender, val sent: String)

/**
 * The requests of [OfflinePages], keeping what each answer leaves in [store]. A write sends the local text against
 * the base's version. A success makes it the base, keeps the page fresh unless a change arrived meanwhile and makes every
 * other kept answer stale (the diary's period answer shows the text). A `409` or `412` reads the server, merges base, local and server with
 * [NoteMerge] and sends the merge, up to [MAX_PAGE_MERGE_ROUNDS] times. No answer, a `5xx` or a `429` keeps the text
 * on the device, and a `404` forgets the page with its local text: the server no longer has its item. A `403` that
 * refuses the text because the member is a viewer of the space ([refusesAViewer]) takes the text out of the page, which
 * is read again next, and hands it to [refuse], which lists it among the refused changes. Any other refusal answers
 * [PageWrite.Refused] with the text kept.
 */
private class PageSync(
    private val store: OfflineStore,
    private val state: LayerState,
    private val refuse: suspend (account: String, page: KeptPage, request: ApiRequest) -> Unit,
) {
    /**
     * Sends [text], the local text of [page], merging with the server's text on a stale version. The answer compares
     * what the page holds afterwards with what the writer sent: the same text is [PageWrite.Saved] or [PageWrite.Kept],
     * another one [PageWrite.Merged].
     */
    suspend fun push(writing: PageWriting, page: KeptPage, text: String, round: Int = 0): RepositoryResult<PageWrite> =
        when (val step = attempt(writing, page, text, last = round == MAX_PAGE_MERGE_ROUNDS)) {
            is Attempt.Saved -> RepositoryResult.Content(
                if (step.text == writing.sent) PageWrite.Saved(step.etag) else PageWrite.Merged(step.etag, step.text),
            )
            Attempt.Waits -> held(writing.account, page, text, writing.sent)
            is Attempt.Finished -> step.result
            is Attempt.Rebased -> push(writing, step.page, step.text, round + 1)
        }

    /**
     * What a write that waits for the server answers: [PageWrite.Kept] or the merge, or [FailureKind.UNAVAILABLE] when
     * the device does not hold [text] of [page], as when it could not write the file.
     */
    suspend fun held(account: String, page: KeptPage, text: String, sent: String): RepositoryResult<PageWrite> =
        if (store.pages.page(account, page.itemId, page.space)?.local == text) {
            RepositoryResult.Content(page.held(text, sent))
        } else {
            RepositoryResult.Failure(FailureKind.UNAVAILABLE)
        }

    /** Reads the server's page of [itemId], which becomes the base; [kept] answers when the server cannot. */
    suspend fun fetched(
        account: String,
        itemId: String,
        kept: KeptPage?,
        sender: QueueSender,
        space: String?,
    ): RepositoryResult<PageDocument> {
        val sentAt = state.locked { state.freshness.signal }
        val clears = store.clearedNow(space)
        val response = sender.send(readOf(itemId, space))
        state.answered(response)
        val etag = (response as? ApiResponse.Success)?.etag
        return when {
            response is ApiResponse.Success && etag != null -> {
                store.pages.keep(account, KeptPage(itemId, response.body, etag, null, space), clears)
                state.locked { state.freshness.kept(account, readOf(itemId, space).key(), sentAt) }
                RepositoryResult.Content(PageDocument(response.body, etag))
            }
            response is ApiResponse.Success -> RepositoryResult.Failure(FailureKind.INVALID_DATA)
            response.waits() -> kept?.let { RepositoryResult.Content(it.document()) }
                ?: RepositoryResult.Failure(FailureKind.UNAVAILABLE)
            response.isGone() -> {
                gone(account, itemId, space)
                RepositoryResult.Failure(FailureKind.NOT_FOUND)
            }
            else -> RepositoryResult.Failure(response.failureKind())
        }
    }

    /** One write of [text]; a page without a version reads the server first, as does a stale one before the [last]. */
    private suspend fun attempt(writing: PageWriting, page: KeptPage, text: String, last: Boolean): Attempt {
        val etag = page.etag ?: return rebased(writing, page, text)
        val request = writeOf(page, text, etag)
        val sentAt = state.locked { state.freshness.signal }
        val answer = writing.sender.send(request).also { state.answered(it) }
        return when {
            answer is ApiResponse.Success -> saved(writing.account, page, text, answer.etag ?: etag, sentAt)
            answer.waits() -> Attempt.Waits
            answer.isGone() -> gone(writing.account, page.itemId, page.space)
            answer.refusesAViewer(page.space) -> {
                // A reader that goes away meanwhile leaves neither the record untold nor the page fresh.
                withContext(NonCancellable) {
                    refuse(writing.account, page, request)
                    state.locked { state.freshness.forgot(writing.account, readOf(page.itemId, page.space).key()) }
                }
                Attempt.Finished(RepositoryResult.Failure(answer.failureKind()))
            }
            !answer.isStale() -> refused(writing.account, page, text, answer.failureKind())
            last -> Attempt.Finished(RepositoryResult.Content(PageWrite.Conflict))
            else -> rebased(writing, page, text)
        }
    }

    /**
     * The server holds [text] at [etag]: it is the base, and every other kept answer turns stale. The page stays fresh
     * unless a change arrived since the write went out at [sentAt]: another member may have written the page after it.
     */
    private suspend fun saved(
        account: String,
        page: KeptPage,
        text: String,
        etag: String,
        sentAt: FreshnessStamp,
    ): Attempt {
        store.pages.replace(account, page.copy(base = text, etag = etag, local = null)) {
            store.queue.textSaved(account, readOf(page.itemId, page.space).path, page.space)
        }
        state.locked {
            val unchanged = state.freshness.signal == sentAt
            state.freshness.wrote()
            val key = readOf(page.itemId, page.space).key()
            state.freshness.kept(account, key, if (unchanged) state.freshness.signal else sentAt)
        }
        return Attempt.Saved(etag, text)
    }

    /** The server no longer has the item of the page: nothing is kept of it, its local text included. */
    private suspend fun gone(account: String, itemId: String, space: String?): Attempt.Finished {
        store.pages.forget(account, itemId, space)
        state.locked { state.freshness.forgot(account, readOf(itemId, space).key()) }
        return Attempt.Finished(RepositoryResult.Failure(FailureKind.NOT_FOUND))
    }

    /** Reads the server's text of [page] and merges [text] with it against the base; it becomes the new base. */
    private suspend fun rebased(writing: PageWriting, page: KeptPage, text: String): Attempt {
        val remote = writing.sender.send(readOf(page.itemId, page.space))
        state.answered(remote)
        val read = remote as? ApiResponse.Success
        val version = read?.etag
        return when {
            read != null && version != null -> {
                val next = NoteMerge.merge(page.base.orEmpty(), text, read.body)
                val rebased = page.copy(base = read.body, etag = version, local = next)
                store.pages.replace(writing.account, rebased)
                Attempt.Rebased(rebased, next)
            }
            remote.waits() -> Attempt.Waits
            remote.isGone() -> gone(writing.account, page.itemId, page.space)
            else -> refused(writing.account, page, text, remote.failureKind())
        }
    }

    /** The server refused [text] for [kind]: [PageWrite.Refused] when the device holds it, else a plain failure. */
    private suspend fun refused(account: String, page: KeptPage, text: String, kind: FailureKind): Attempt.Finished {
        val isHeld = store.pages.page(account, page.itemId, page.space)?.local == text
        return Attempt.Finished(
            if (isHeld) RepositoryResult.Content(PageWrite.Refused(kind)) else RepositoryResult.Failure(kind),
        )
    }

    private fun writeOf(page: KeptPage, markdown: String, etag: String) = readOf(page.itemId, page.space).copy(
        method = HttpMethod.Put,
        body = markdown,
        extraHeaders = listOf("If-Match" to etag),
        bodyContentType = MARKDOWN,
    )

    /** What one write of a page did: saved [Saved.text], waits for the server, ended, or rebased onto the server's. */
    private sealed interface Attempt {
        class Saved(val etag: String, val text: String) : Attempt

        data object Waits : Attempt

        class Finished(val result: RepositoryResult<PageWrite>) : Attempt

        class Rebased(val page: KeptPage, val text: String) : Attempt
    }
}

/** What the device holds of this page with [text] on it, answered to a writer that sent [sent]. */
private fun KeptPage.held(text: String, sent: String): PageWrite =
    if (text == sent) PageWrite.Kept else PageWrite.Merged(etag.orEmpty(), text)

/** The server's id of [itemId] once the queue has answered the write that made it, else [itemId] itself. */
private fun QueueState?.serverIdOf(itemId: String): String = this?.ids?.get(itemId) ?: itemId

/** Whether [itemId] is an id the device made for a write that still waits for the server. */
private fun QueueState?.waitsFor(itemId: String): Boolean = this?.writes.orEmpty().any { it.newId == itemId }

/** The request that reads the page of [itemId] in [space]; the page's freshness is found by its key. */
private fun readOf(itemId: String, space: String?) =
    ApiRequest(HttpMethod.Get, "/api/items/$itemId/page.md", space = space)

/** No answer, a server error or a throttle: what can be written later. */
private fun ApiResponse.waits(): Boolean =
    this is ApiResponse.Failure && (status == null || kind == FailureKind.UNAVAILABLE)

/** A refusal because the version written against is not the page's any more. */
private fun ApiResponse.isStale(): Boolean =
    this is ApiResponse.Failure && (status == CONFLICT_STATUS || status == PRECONDITION_FAILED_STATUS)

/** A refusal of a text of [space] because the member is a viewer there. */
private fun ApiResponse.refusesAViewer(space: String?): Boolean =
    space != null && this is ApiResponse.Failure && status == FORBIDDEN_STATUS && errorCode() == SPACE_READ_ONLY_CODE

/** The server does not have the item of the page (any more). */
private fun ApiResponse.isGone(): Boolean = this is ApiResponse.Failure && status == NOT_FOUND_STATUS

private fun ApiResponse.failureKind(): FailureKind = (this as? ApiResponse.Failure)?.kind ?: FailureKind.INVALID_DATA
