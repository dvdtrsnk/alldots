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
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException

/** How often a write of a page merges with what changed elsewhere before it answers [PageWrite.Conflict]. */
internal const val MAX_PAGE_MERGE_ROUNDS = 3

private const val PAGES = "pages"

/** The [KeptPage.order] of a page file that names none, as an app wrote it that knew no order. */
private const val UNORDERED = 0L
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
 *
 * [unanswered] is the text that was sent against [etag] and of which the device does not know whether the server took
 * it; a page that has one has a [local] text too. It is there from before the request goes out until a save of the page
 * is taken, the server's text is merged into the page or the local text is taken out of it. While there is one, the
 * server's page is read before the next save. It is kept by [KeptUnanswered].
 *
 * [order] tells which of the copies of one item, one for each tenant it was read in, has the newer [base]: a base that
 * came from the server is put after every copy of the item that is kept then, and typing, a merge of two copies and a
 * move to another tenant or id leave the order of the base they stand on. It is `null` until such a base is kept and
 * [UNORDERED] in a file that says none, the oldest there is.
 */
internal data class KeptPage(
    val itemId: String,
    val base: String?,
    val etag: String?,
    val local: String?,
    val space: String? = null,
    val order: Long? = null,
    val unanswered: String? = null,
) {
    /** What the page holds: the local text when there is one, else the base. */
    val text: String get() = local ?: base.orEmpty()

    /** What the editor shows: the local text when there is one, else the base, with the base and its version. */
    fun document(): PageDocument = PageDocument(text, etag.orEmpty(), onServer = base.orEmpty())

    /**
     * What the local text is merged over with [server], the text the server holds: the [base], with what the
     * [unanswered] text and the server's made of it alike ([NoteMerge.mergeBase]).
     */
    fun mergeBase(server: String): String =
        unanswered?.let { NoteMerge.mergeBase(base.orEmpty(), it, server) } ?: base.orEmpty()

    /**
     * This copy, of the tenant or the id the page left, and [there], the one kept where it is, as one page. The copy
     * with the newer base gives the base and its version, and its text takes in the one that the older copy holds and
     * the server does not, merged over the base that was written on, with what the newer base took of an
     * unanswered text ([baseBelow]). A copy without a base of the server is older than one with it, and its base is a
     * blank page. Of two copies in one place of the order this one counts as the newer.
     *
     * The unanswered text of the newer copy stays, else the one of the older copy when both have one version: with
     * another version that save is settled, and its text beside the newer base would bring back what was deleted since.
     */
    fun joined(there: KeptPage?): KeptPage {
        if (there == null) return this
        val (newer, older) = if (isNewerThan(there)) this to there else there to this
        val merged = older.local?.let { NoteMerge.merge(older.baseBelow(newer), it, newer.text) }
        val sent = newer.unanswered ?: older.unanswered?.takeIf { older.etag == newer.etag }
        return when {
            merged == null -> newer
            else -> newer.copy(local = merged.takeUnless { sent == null && it == newer.base }, unanswered = sent)
        }
    }

    /**
     * What the local text of this older copy is merged over with [newer]: [mergeBase] when that one's base is of
     * another version, as it is what the server held later. Two bases of one version say nothing of a save sent
     * against it.
     */
    private fun baseBelow(newer: KeptPage): String =
        if (etag == newer.etag) base.orEmpty() else mergeBase(newer.base.orEmpty())

    private fun isNewerThan(there: KeptPage): Boolean = when {
        base == null && there.base != null -> false
        base != null && there.base == null -> true
        else -> (order ?: UNORDERED) >= (there.order ?: UNORDERED)
    }
}

/**
 * The note pages of the account, one file per page under `<account>/pages/`, named by a 64-bit FNV-1a hash of its item
 * id and repeating the id, the account and a version; a file of another version or account, or one that cannot be
 * decoded, reads as nothing and is deleted, and one naming another item reads as nothing
 * (docs/adr/2026-11-23-note-edits-merge-three-ways-and-wait-on-the-device.md).
 */
@Suppress("TooManyFunctions") // The one owner of the kept page files: each way it changes them is a function.
internal class KeptPages(private val store: OfflineStore) {
    /** The files of the account in use that hold a local text, as they were last written. */
    private val unsentFiles = HashSet<String>()
    private val mutableUnsent = MutableStateFlow(0)
    private val unanswered = KeptUnanswered(store)

    /** How many pages of the account in use hold a text the server does not, of every tenant. */
    val unsent: StateFlow<Int> = mutableUnsent.asStateFlow()

    /** Finds the pages of [account], in use from now on, with a local text. Called with the store's lock held. */
    fun used(account: String) {
        reset()
        listCacheDirectory("${store.root}/$account/$PAGES").forEach { name ->
            if (read(account, name)?.local != null) unsentFiles += store.pageFile(account, name)
        }
    }

    /** Forgets what is held in memory; called by the store, with its lock held, when the account changes or ends. */
    fun reset() {
        unsentFiles.clear()
    }

    /**
     * Tells how many pages hold a local text. [OfflineStore.using] calls it after its block, so a page that one block
     * writes in one place and deletes in another is not counted twice meanwhile.
     */
    fun tellUnsent() {
        mutableUnsent.value = unsentFiles.size
    }

    suspend fun page(account: String, itemId: String, space: String?): KeptPage? =
        store.using(account, keeping = false) {
            read(account, keptFileName(space, itemId))?.takeIf { it.itemId == itemId && it.space == space }
        }

    /**
     * Keeps [page]. With [clears], the [OfflineStore.clearedOf] the request that read it went out under, a page read
     * from the server is not kept when the answers were cleared or its space was lost since: it may hold what that
     * removed, nor over a text that a move brought there meanwhile.
     */
    suspend fun keep(account: String, page: KeptPage, clears: Long? = null) {
        store.using(account, keeping = true) {
            if (clears != null && clears != store.clearedOf(page.space)) return@using
            if (clears != null && at(account, page.itemId, page.space)?.local != null) return@using
            page.space?.let { store.spaces.note(account, it) }
            write(account, page)
        }
    }

    /**
     * Keeps [page] with the local text [text], which was merged with the page of [over], and answers the text as it
     * goes out. `null`, with nothing kept, when [over] is not what the device holds any more: the item was moved since,
     * the server's id of it became known, or a text was brought into the page. The text has to be merged with what is
     * there now.
     */
    suspend fun keepWritten(account: String, page: KeptPage, text: String, over: PagePlace): SentText? =
        store.using(account, keeping = true) {
            val isThere = store.queue.stateNow(account).serverIdOf(over.itemId) == over.itemId &&
                store.moves.tenantOf(over.itemId, over.asked) == over.space
            if (!isThere || at(account, over.itemId, over.space) != over.page) return@using null
            page.space?.let { store.spaces.note(account, it) }
            sent(account, page, text, isWritten = write(account, page))
        }

    /**
     * Remembers the text of [sent] in the file of [page] as [KeptPage.unanswered], before it goes out against the
     * version of [page], and answers the page with it. Nothing else of the file changes. `null`, with nothing written,
     * when the page is not kept there as it was any more: a move took it away or brought a copy of another version or
     * with an unanswered text, or its space was lost. Its text goes out from where it is now. A page without a file,
     * for want of room, is sent all the same.
     */
    suspend fun sending(account: String, page: KeptPage, sent: SentText): KeptPage? =
        store.using(account, keeping = true) {
            val now = at(account, page.itemId, page.space)
            val isSame = now?.let { it.etag == page.etag && it.unanswered == page.unanswered }
                ?: !wasTaken(page, sent)
            if (!isSame && (now == null || sent.wasKept)) return@using null
            if (now != null && isSame) write(account, now.copy(unanswered = sent.text))
            page.copy(unanswered = sent.text)
        }

    /** Whether [page], which is not kept in its place, was there as [sent] was kept, or is kept elsewhere now. */
    private fun wasTaken(page: KeptPage, sent: SentText): Boolean =
        sent.held != null || store.moves.tenantOf(page.itemId, page.space) != page.space

    /**
     * [text] of [page] as it goes out, with what the file of the page holds, which lacks it for want of room when the
     * page [isWritten] is not true: the file is then the one of before, also where it happens to hold the same text.
     */
    private fun sent(account: String, page: KeptPage, text: String, isWritten: Boolean): SentText {
        val now = at(account, page.itemId, page.space)
        return SentText(text, now?.local, (now ?: page).base, wasKept = isWritten && now?.local == text)
    }

    /**
     * The one page of [itemId], for a reader or a writer bound to the tenant [asked]. Once the queue knows the server's
     * id of an item the device made, every copy of the page, in any tenant and under any id the device made for the
     * item, is first carried to the server's id in the tenant the item is in ([carried]). Of any other item the copy in
     * [asked] is carried to where the item is now.
     */
    suspend fun gathered(account: String, itemId: String, asked: String?): PagePlace =
        store.using(account, keeping = false) { gatheredNow(account, itemId, asked) }
            ?: PagePlace(null, itemId, asked, asked, null)

    private fun gatheredNow(account: String, itemId: String, asked: String?): PagePlace {
        val queued = store.queue.stateNow(account)
        val target = queued.serverIdOf(itemId)
        val made = queued.ids.filterValues { it == target }.keys
        val copies = if (made.isEmpty()) {
            listOfNotNull(at(account, target, asked))
        } else {
            (made + target).flatMap { copiesOf(account, it) }
        }
        val told = tenantTold(queued, target, made, copies) ?: MovedTo(asked)
        // A place the device was told of again, after another one, can still have the move away from it known.
        val from = if (told.space == store.moves.tenantOf(target, asked)) asked else told.space
        val space = store.moves.tenantOf(target, from)
        var page = at(account, target, space)
        var isCarried = true
        copies.filter { it.itemId != target || it.space != space }.forEach { copy ->
            isCarried = carried(account, copy, target, space) && isCarried
            page = if (isCarried) {
                at(account, target, space)
            } else {
                copy.joined(page).copy(itemId = target, space = space)
            }
        }
        return PagePlace(queued, target, from, space, page, isCarried)
    }

    /**
     * The tenant the device was last told the item [target] is in, which it made under the ids [made]: where the server
     * answered the newest base of its page, else where it answered the creation. `null` when the device knows neither,
     * keeps no copy of the page, or did not make the item.
     */
    private fun tenantTold(
        queued: QueueState,
        target: String,
        made: Set<String>,
        copies: List<KeptPage>,
    ): MovedTo? {
        if (made.isEmpty() || copies.isEmpty()) return null
        val read = copies.filter { it.itemId == target && it.base != null }.maxByOrNull { it.order ?: UNORDERED }
        val creation = queued.settled.lastOrNull { it.write.newId in made }?.write
        return if (read != null) MovedTo(read.space) else creation?.let { MovedTo(it.shownIn) }
    }

    /**
     * The page of [itemId] in [space] as the server last held it, for a text of it that was refused: [record] runs
     * first and the local text is removed after it, with the unanswered one. `null`, without running [record], when no
     * page is kept, as when the space was lost meanwhile. Called with the store's lock held.
     */
    fun <T> withoutLocalText(account: String, itemId: String, space: String?, record: () -> T): T? {
        val page = read(account, keptFileName(space, itemId))?.takeIf { it.itemId == itemId && it.space == space }
        return page?.let { record().also { write(account, page.copy(local = null, unanswered = null)) } }
    }

    /** [delete], unless the page holds a text the server does not. Called with the store's lock held. */
    fun deleteUnwritten(account: String, itemId: String, space: String?) {
        if (at(account, itemId, space)?.local == null) delete(account, itemId, space)
    }

    /** Whether a page of [itemId] is kept in [space]; called with the store's lock held. */
    fun holds(account: String, itemId: String, space: String?): Boolean = at(account, itemId, space) != null

    /** The items whose page is kept for [space]; called with the store's lock held. */
    fun items(account: String, space: String): List<String> = pagesOf(account, space).map { it.itemId }

    /** Removes the page of [itemId] in [space]; called with the store's lock held. */
    fun delete(account: String, itemId: String, space: String?) {
        deleteFile(account, keptFileName(space, itemId))
    }

    /** [moved] for each of [itemIds], for a caller that does not hold the store's lock. */
    suspend fun relocate(account: String, itemIds: List<String>, from: String?, to: String?) {
        store.using(account, keeping = true) { itemIds.forEach { moved(account, it, from, to) } }
    }

    /**
     * [carried] for the page of [itemId] from the tenant [from] to [to]; whether nothing of it is left in [from].
     * Called with the store's lock held.
     */
    fun moved(account: String, itemId: String, from: String?, to: String?): Boolean {
        val source = if (from == to) null else at(account, itemId, from)
        return source == null || carried(account, source, itemId, to)
    }

    /**
     * Keeps the copy [source] as the page of [itemId] in [to], written there before the old file is deleted, and
     * answers whether the old one is gone. With a page that is there already, both become one ([KeptPage.joined]).
     * Without room for it, copies that hold only what the server has are deleted, and others stay where they are.
     * Called with the store's lock held.
     */
    private fun carried(account: String, source: KeptPage, itemId: String, to: String?): Boolean {
        val target = at(account, itemId, to)
        val written = write(account, source.joined(target).copy(itemId = itemId, space = to))
        val isServers = source.local == null && target?.local == null
        // A copy that stayed alone would be taken for the page of now.
        if (!written && isServers) delete(account, itemId, to)
        if (written || isServers) delete(account, source.itemId, source.space)
        to?.let { store.spaces.note(account, it) }
        return written || isServers
    }

    /** The order of a base that comes from the server now, after those of all copies of [itemId]. */
    private fun nextOrder(account: String, itemId: String): Long =
        copiesOf(account, itemId).mapNotNull { it.order }.fold(UNORDERED, ::maxOf) + 1

    /** The page of [itemId] of each tenant that has one. */
    private fun copiesOf(account: String, itemId: String): List<KeptPage> {
        val name = keptFileName(null, itemId)
        return listCacheDirectory("${store.root}/$account/$PAGES").filter { it.substringAfter('-') == name }
            .mapNotNull { file -> read(account, file)?.takeIf { it.itemId == itemId } }
    }

    /**
     * Moves every page of the space [space] that holds a text the server does not have, or of which [to] has a copy
     * too, to [to] and removes the others, and answers whether none is left. Called with the store's lock held.
     */
    fun returned(account: String, space: String, to: String?): Boolean = pagesOf(account, space).map { page ->
        if (page.local == null && !holds(account, page.itemId, to)) {
            delete(account, page.itemId, space)
            true
        } else {
            moved(account, page.itemId, space, to)
        }
    }.all { it }

    /** What the person wrote in the pages of [space] that the server does not have. Called with the lock held. */
    fun lostTexts(account: String, space: String, at: String): List<QueuedWriteFailure> =
        pagesOf(account, space).mapNotNull { it.lost(at) }

    /** [lostTexts] for the one page of [itemId]. */
    fun lostText(account: String, itemId: String, space: String?, at: String): QueuedWriteFailure? =
        this.at(account, itemId, space)?.lost(at)

    /** The server's id of an item whose page is kept for [space]. Called with the store's lock held. */
    fun itemIn(account: String, space: String, unmade: Set<String>): String? =
        pagesOf(account, space).map { it.itemId }.firstOrNull { isServerId(it) && it !in unmade }

    /**
     * The server took the text of [sent] at the place of [taken], as its version: it is the base of the page there. A
     * text that reached the page since, written or brought by a move, stays; one that is kept with another base than
     * [sent] was written on is merged with what the server took. [then] runs under the same hold of the lock. Nothing
     * happens when the page is not kept any more, as when its space was lost meanwhile.
     */
    suspend fun took(account: String, taken: KeptPage, sent: SentText, then: () -> Unit) {
        store.using(account, keeping = true) {
            val page = at(account, taken.itemId, taken.space) ?: return@using
            val local = if (page.base == sent.over) {
                page.local.takeUnless { it == sent.text || it == sent.held }
            } else {
                page.local?.let { NoteMerge.merge(page.mergeBase(sent.text), it, sent.text) }
                    .takeUnless { it == sent.text }
            }
            val saved = page.copy(base = sent.text, etag = taken.etag, local = local, order = null, unanswered = null)
            write(account, saved)
            then()
        }
    }

    /**
     * Merges the text of [sent], written over the base of [page], with what the server holds now, [read], which
     * becomes the base. An unanswered text of the page is part of the base of that merge as far as the server holds
     * it, and is forgotten with it ([KeptPage.mergeBase]). What a move brought into the page since is merged instead,
     * over the base it is kept with, as it holds the sent text. Answers the page with the merge, and the merge as it
     * goes out next; `null` when a move took the page away meanwhile, so that its text goes out from where it is now,
     * against the base it was written over.
     */
    suspend fun rebase(account: String, page: KeptPage, sent: SentText, read: PageDocument): Pair<KeptPage, SentText>? =
        store.using(account, keeping = true) {
            val now = at(account, page.itemId, page.space)
            if (now == null && wasTaken(page, sent)) return@using null
            val brought = now?.takeIf { it.base != sent.over || (it.local != null && it.local != sent.held) }
            val base = (brought ?: page).mergeBase(read.markdown)
            val merged = NoteMerge.merge(base, brought?.text ?: sent.text, read.markdown)
            val rebased = page.copy(
                base = read.markdown,
                etag = read.etag,
                local = merged,
                order = null,
                unanswered = null,
            )
            val isWritten = now != null && write(account, rebased)
            rebased to sent(account, rebased, merged, isWritten)
        }

    private fun KeptPage.lost(at: String): QueuedWriteFailure? =
        local?.let { lostText(itemId, space, writtenBeyond(base, it), at) }

    private fun at(account: String, itemId: String, space: String?): KeptPage? =
        read(account, keptFileName(space, itemId))?.takeIf { it.itemId == itemId && it.space == space }

    private fun pagesOf(account: String, space: String): List<KeptPage> {
        val prefix = spaceFilePrefix(space)
        return listCacheDirectory("${store.root}/$account/$PAGES").filter { it.startsWith(prefix) }
            .mapNotNull { read(account, it) }
    }

    /**
     * Removes every page kept for the space [space], the ones with a local text included; called with the store's lock
     * held.
     */
    fun forgetSpace(account: String, space: String) {
        val prefix = spaceFilePrefix(space)
        listCacheDirectory("${store.root}/$account/$PAGES").filter { it.startsWith(prefix) }
            .forEach { deleteFile(account, it) }
        unanswered.deleteAll(account, prefix)
    }

    private fun deleteFile(account: String, name: String) {
        val path = store.pageFile(account, name)
        store.delete(path)
        unsentFiles -= path
        unanswered.delete(account, name)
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
                if (read(account, name)?.local == null) {
                    deleteCachePath(store.pageFile(account, name))
                    unanswered.delete(account, name)
                }
            }
        }
    }

    /**
     * Writes the file of [page], whose base came from the server now when it has no order yet, and then the one of its
     * unanswered text; without room for that one no unanswered text is remembered. Answers whether the page was written.
     */
    private fun write(account: String, page: KeptPage): Boolean {
        val file = KeptPageFile(
            OFFLINE_FILE_VERSION,
            account,
            page.itemId,
            page.base,
            page.etag,
            page.local,
            page.space,
            page.order ?: nextOrder(account, page.itemId),
        )
        val text = store.json.encodeToString(KeptPageFile.serializer(), file)
        val name = keptFileName(page.space, page.itemId)
        val path = store.pageFile(account, name)
        // A file that could not be written still holds what it did.
        val written = store.write(path, text)
        if (written && page.local != null) unsentFiles += path else if (written) unsentFiles -= path
        if (written) unanswered.write(account, name, page)
        return written
    }

    private fun read(account: String, name: String): KeptPage? {
        val path = store.pageFile(account, name)
        val text = readCacheFile(path) ?: return null
        val file = decoded(text)?.takeIf { it.version == OFFLINE_FILE_VERSION && it.account == account }
        if (file == null) deleteCachePath(path)
        return file?.let { KeptPage(it.itemId, it.base, it.etag, it.local, it.space, it.order) }
            ?.let { it.copy(unanswered = unanswered.textOf(account, name, it)) }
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

/**
 * The page of an item as the device holds it: under [itemId], the server's id once [queued] knows it, in [space], where
 * the moves the device knows lead an item of [asked]. Without room to carry a copy there, [page] is what the copies
 * hold together and [isCarried] is `false`: the text of that copy is only in its old file, so the page is not written.
 */
internal class PagePlace(
    val queued: QueueState?,
    val itemId: String,
    val asked: String?,
    val space: String?,
    val page: KeptPage?,
    val isCarried: Boolean = true,
)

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
    val order: Long = UNORDERED,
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
 * first. The text is kept, then written as [PageSync] describes. Every such write of a page whose last save got no
 * answer, from a read, a writer or the background, starts with a read of the server's page. A page of an item the
 * device created and the server has not answered yet waits for the server's id; once the queue knows that id, a read, a
 * write, a send and a question for the unsent text first carry every copy of the page to it ([KeptPages.gathered]).
 * [changed] emits the item id of every page whose write merged, so every window showing it reads it again.
 */
class OfflinePages internal constructor(
    private val store: OfflineStore,
    private val state: LayerState,
    refuse: suspend (account: String, page: KeptPage, request: ApiRequest) -> Unit,
    lose: suspend (account: String, itemId: String, space: String?) -> Unit,
    private val sender: () -> QueueSender?,
) {
    private val lock = Mutex()
    private val sync = PageSync(store, state, refuse, lose)
    private val unloaded = UnloadedAppModules(store)
    private val mutableChanged = MutableSharedFlow<String>(
        extraBufferCapacity = WAITING_PAGE_CHANGES,
        onBufferOverflow = BufferOverflow.DROP_OLDEST,
    )

    /** The item id of each page whose write merged with what changed elsewhere. */
    val changed: Flow<String> = mutableChanged.asSharedFlow()

    internal suspend fun read(itemId: String, asked: String?): RepositoryResult<PageDocument> = lock.withLock {
        val sender = sender()
        val account = sender?.account()?.takeIf { worksFor(it) }
            ?: return@withLock RepositoryResult.Failure(FailureKind.UNAUTHORIZED)
        // Taken before the page is read. Until the first list of the app modules is loaded the server's copy of a page
        // of an item in an app module's database is not answered from the device, as its other reads are not; a page
        // with a local text is what the person wrote and is.
        // Adopting the kept list opens the gate for what every window shows, so they are told.
        val offline = state.locked { state.connectivity.offline }
        if (offline && unloaded.adoptKept(account)) state.tellWindows()
        val gate = unloaded.gate(account)
        val place = store.pages.gathered(account, itemId, asked)
        val target = place.itemId
        val space = place.space
        val kept = place.page?.takeUnless { page ->
            page.local == null && space == null && gate?.holdsBackPage(target, itemId) == true
        }
        val served = state.locked {
            state.connectivity.offline || state.freshness.isFresh(account, readOf(target, space).key())
        }
        when {
            kept != null && (served || !place.isCarried) -> RepositoryResult.Content(kept.document())
            place.queued.waitsFor(target) -> RepositoryResult.Content(kept?.document() ?: PageDocument("", ""))
            kept?.local != null -> writtenFirst(PageWriting(account, sender, kept.local, kept.etag), kept, itemId)
            else -> sync.fetched(account, target, kept, sender, space)
        }
    }

    /**
     * Writes [markdown] for its [author], the account that was signed in when the person wrote it. A write waits for
     * its turn, and the person may have signed out and another one in by then: the text is then dropped, as nothing of
     * it may reach the pages or the session of the other account, and signing out removed those of the author.
     */
    internal suspend fun write(
        itemId: String,
        markdown: String,
        etag: String,
        base: String,
        asked: String?,
        author: String? = sender()?.account(),
    ): RepositoryResult<PageWrite> = lock.withLock {
        val sender = sender()
        val account = sender?.account()?.takeIf { it == author }
            ?: return@withLock RepositoryResult.Failure(FailureKind.UNAUTHORIZED)
        repeat(MAX_FOLLOWED_MOVES + 1) {
            val written = writtenNow(account, sender, itemId, PageDocument(markdown, etag, base), asked)
            if (written != null) return@withLock written
        }
        RepositoryResult.Failure(FailureKind.UNAVAILABLE)
    }

    /**
     * Writes [edited], the text of the writer with the version and the text it was edited from, where the item is now;
     * `null` when the page changed on the device before the text was kept. A page of which a copy cannot be carried is
     * not written: the copy would be merged with this text again later.
     */
    private suspend fun writtenNow(
        account: String,
        sender: QueueSender,
        itemId: String,
        edited: PageDocument,
        asked: String?,
    ): RepositoryResult<PageWrite>? {
        val (markdown, etag, base) = edited
        val place = store.pages.gathered(account, itemId, asked)
        if (!place.isCarried) return RepositoryResult.Failure(FailureKind.UNAVAILABLE)
        val (queued, target, space) = Triple(place.queued, place.itemId, place.space)
        val kept = place.page
        // The writer may have edited on from a text that was refused and left the page. Against that text a merge would
        // take what the writer typed before for something deleted elsewhere, so it goes against the server's text.
        val served = queued?.takeIf { kept?.local == null }?.textRefusedAgainst(readOf(target, space).path, space, etag)
        val from = served ?: base
        val fresh = KeptPage(target, base.takeIf { etag.isNotEmpty() }, etag.takeIf { it.isNotEmpty() }, null, space)
        val page = when {
            kept == null -> fresh.copy(local = markdown)
            // What the writer read has a base of the server and what is kept has none: they meet as two copies do.
            kept.base == null && etag.isNotEmpty() -> kept.joined(fresh.copy(base = from, local = markdown))
            else -> kept.copy(local = kept.with(markdown, from))
        }.let { it.copy(local = it.text) }
        val writing = PageWriting(account, sender, markdown, etag)
        return store.pages.keepWritten(account, page, page.text, over = place)?.let { sent ->
            val written = if (queued.waitsFor(target)) {
                sync.held(writing, page, sent)
            } else {
                sync.push(writing, page, sent)
            }
            written.also { told(itemId, target, it) }
        }
    }

    /** The text of this page with [markdown], which a writer made of [from]. */
    private fun KeptPage.with(markdown: String, from: String): String {
        val current = local ?: base
        return if (current == null || current == from) markdown else NoteMerge.merge(from, markdown, current)
    }

    /** The local text of the page of [itemId] that the server does not hold yet, or `null`. */
    internal suspend fun localText(itemId: String, asked: String?): String? {
        val account = sender()?.account() ?: return null
        return store.pages.gathered(account, itemId, asked).page?.local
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
            .map { (page, _) -> waitsAfterWriting(account, sender, page) }
            .any { it }
    }

    /** Writes the local text of [page] when the server knows its item; whether it still waits for the server. */
    private suspend fun waitsAfterWriting(account: String, sender: QueueSender, page: KeptPage): Boolean {
        // Read again: the page may have moved here, and taken in the text of another one.
        val place = store.pages.gathered(account, page.itemId, page.space)
        val target = place.itemId
        if (place.queued.waitsFor(target) || !place.isCarried) return true
        val now = place.page
        val written = now?.local?.let { sync.push(PageWriting(account, sender, it, now.etag), now, SentText(now, it)) }
        written?.let { told(page.itemId, target, it) }
        val refused = when (written) {
            null -> true
            is RepositoryResult.Content -> written.value is PageWrite.Refused
            is RepositoryResult.Failure -> written.kind != FailureKind.UNAVAILABLE
        }
        return !refused && store.pages.gathered(account, target, place.space).page?.local != null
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
        val written = sync.push(writing, page, SentText(page, writing.sent))
        told(itemId, page.itemId, written)
        val place = store.pages.gathered(writing.account, page.itemId, page.space)
        val now = place.page
            ?: return written as? RepositoryResult.Failure ?: RepositoryResult.Failure(FailureKind.UNAUTHORIZED)
        return if (written is RepositoryResult.Failure && now.local == null) {
            sync.fetched(writing.account, place.itemId, now, writing.sender, place.space)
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

/**
 * The text a request of a page is about: [text] it sends, and [held] the local text of the page as it went out, so that
 * a text that reached the page meanwhile is told apart from both; [over] is the base the page was kept with then.
 * [wasKept] says whether the file of the page took [text], so that another local text there is one that holds it too.
 */
internal class SentText(
    val text: String,
    val held: String?,
    val over: String?,
    val wasKept: Boolean = held == text,
) {
    /** [text], the local text of [page] as it was read from the device. */
    constructor(page: KeptPage, text: String) : this(text, held = text, over = page.base)
}

/**
 * A write of a page under way: the account it is kept for, the sender, the Markdown the writer sent and the version it
 * was edited from.
 */
private class PageWriting(val account: String, val sender: QueueSender, val sent: String, val etag: String?)

/**
 * The requests of [OfflinePages], keeping what each answer leaves in [store]. A write sends the local text against
 * the base's version. A success makes it the base, keeps the page fresh unless a change arrived meanwhile and makes every
 * other kept answer stale (the diary's period answer shows the text). A `409` or `412` reads the server, merges base,
 * local and server with [NoteMerge] and sends the merge, up to [MAX_PAGE_MERGE_ROUNDS] times. No answer, a `5xx` or a
 * `429` keeps the text on the device.
 *
 * A text is remembered with the page before it goes out ([KeptPages.sending]), and only a save that is taken, a merge
 * with the server's text or the local text leaving the page forgets it: a refusal can be the answer to a repetition of
 * a request that the server took. A page that remembers one reads the server before its next save, which is none of the
 * rounds: with the version the text was sent against, the server did not take it and the local text is remembered in
 * its place. With another one the remembered text stays. The local text goes out against the version of the page either
 * way, so only a `409` or `412` merges, and a viewer is refused the text as it was written, with the version an open
 * editor goes on from.
 *
 * A `404` hands the page to [lose], which lists a text the server never took and forgets the page. A `403` that refuses
 * the text because the member is a viewer of the space ([refusesAViewer]) takes the text out of the page, which is read
 * again next, and hands it to [refuse], which lists it among the refused changes. Any other refusal answers
 * [PageWrite.Refused] with the text kept. A page whose item moved is moved along: a read told so, or answered after the
 * device learned of the move, is repeated where the item is, and a write that followed it leaves its base there.
 */
@Suppress("TooManyFunctions") // The requests of a page: each way one of them ends is a function.
private class PageSync(
    private val store: OfflineStore,
    private val state: LayerState,
    private val refuse: suspend (account: String, page: KeptPage, request: ApiRequest) -> Unit,
    private val lose: suspend (account: String, itemId: String, space: String?) -> Unit,
) {
    /**
     * Sends [sent], the local text of [page], merging with the server's text on a stale version. The answer compares
     * what the page holds afterwards with what the writer sent: the same text is [PageWrite.Saved] or [PageWrite.Kept],
     * another one [PageWrite.Merged]. So is the same text of a page with a version that was merged, as the writer and
     * every window showing the page go on from its new version.
     */
    suspend fun push(writing: PageWriting, page: KeptPage, sent: SentText): RepositoryResult<PageWrite> =
        pushed(writing, page, sent, round = 0)

    /** [push] in its [round]. A [page] with an unanswered text is read first, unless [read] is that read. */
    private suspend fun pushed(
        writing: PageWriting,
        page: KeptPage,
        sent: SentText,
        round: Int,
        read: Attempt.Read? = null,
    ): RepositoryResult<PageWrite> {
        val step = if (page.unanswered != null && read == null) {
            rebased(writing, page, sent, isBeforeSave = true)
        } else {
            attempt(writing, page, sent, last = round == MAX_PAGE_MERGE_ROUNDS, remembers = read?.isChanged != true)
        }
        return when (step) {
            is Attempt.Saved -> RepositoryResult.Content(
                if (step.text == writing.sent && (round == 0 || writing.etag.isNullOrEmpty())) {
                    PageWrite.Saved(step.etag)
                } else {
                    PageWrite.Merged(step.etag, step.text)
                },
            )
            Attempt.Waits -> held(writing, page, sent)
            is Attempt.Finished -> step.result
            is Attempt.Read -> pushed(writing, step.page, step.sent, round, step)
            is Attempt.Rebased -> pushed(writing, step.page, step.sent, round + 1)
        }
    }

    /**
     * What a write that waits for the server answers: [PageWrite.Kept] or the merge, or [FailureKind.UNAVAILABLE] when
     * the device does not hold the text of [sent] in [page], as when it could not write the file. A page that took it
     * and moved meanwhile, or went to the server's id of its item, may hold it merged with what was there, as may one
     * that a text was brought into.
     */
    suspend fun held(writing: PageWriting, page: KeptPage, sent: SentText): RepositoryResult<PageWrite> {
        val account = writing.account
        // A move is known before the page is carried, and in between the page is still at its old place.
        val now = store.pages.gathered(account, page.itemId, page.space).page
        val local = now?.local
        return when {
            now != null && local == sent.text -> RepositoryResult.Content(page.held(local, writing))
            now != null && local != null && sent.wasKept -> RepositoryResult.Content(now.held(local, writing))
            else -> RepositoryResult.Failure(FailureKind.UNAVAILABLE)
        }
    }

    /** Sends [request] for [account] and learns from the answer whether the server was reached. */
    private suspend fun QueueSender.ask(account: String, request: ApiRequest): ApiResponse =
        send(account, request).also { state.answered(it) }

    /** Reads the server's page of [itemId], which becomes the base; [kept] answers when the server cannot. */
    suspend fun fetched(
        account: String,
        itemId: String,
        kept: KeptPage?,
        sender: QueueSender,
        space: String?,
        followed: Int = 0,
    ): RepositoryResult<PageDocument> {
        val sentAt = state.locked { state.freshness.signal }
        val clears = store.clearedNow(space)
        val place = placeOf(itemId, space)
        val response = sender.ask(account, readOf(itemId, space))
        val to = place.after(response)
        if (to != space && followed < MAX_FOLLOWED_MOVES) {
            store.pages.relocate(account, listOf(itemId), space, to)
            val there = store.pages.page(account, itemId, to)
            return if (there?.local != null) {
                RepositoryResult.Content(there.document())
            } else {
                fetched(account, itemId, there, sender, to, followed + 1)
            }
        }
        val etag = (response as? ApiResponse.Success)?.etag
        return when {
            to != space -> kept.orUnavailable()
            response is ApiResponse.Success && etag != null -> RepositoryResult.Content(
                received(account, KeptPage(itemId, response.body, etag, null, space), clears, sentAt),
            )
            response is ApiResponse.Success -> RepositoryResult.Failure(FailureKind.INVALID_DATA)
            response.waits() -> kept.orUnavailable()
            response.isGone() -> {
                gone(account, itemId, space)
                RepositoryResult.Failure(FailureKind.NOT_FOUND)
            }
            else -> RepositoryResult.Failure(response.failureKind())
        }
    }

    private fun KeptPage?.orUnavailable(): RepositoryResult<PageDocument> =
        this?.let { RepositoryResult.Content(it.document()) } ?: RepositoryResult.Failure(FailureKind.UNAVAILABLE)

    /** Keeps [read], the server's page, and answers what the page holds then. */
    private suspend fun received(account: String, read: KeptPage, clears: Long, sentAt: FreshnessStamp): PageDocument {
        store.pages.keep(account, read, clears)
        // A move may have brought a text the server does not have into the page while it was read.
        val brought = store.pages.page(account, read.itemId, read.space)?.takeIf { it.local != null }
        if (brought != null) return brought.document()
        state.locked { state.freshness.kept(account, readOf(read.itemId, read.space).key(), sentAt) }
        return read.document()
    }

    /** Where the device knows the item [itemId] to be as a read of it in [space] goes out. */
    private fun placeOf(itemId: String, space: String?) = AskedAt(itemId, space, store.moves.tenantOf(itemId, space))

    /**
     * The tenant the item is in once [answer] to the read arrived: the one asked, unless the answer tells of a move or
     * the device learned of one meanwhile.
     */
    private fun AskedAt.after(answer: ApiResponse): String? {
        val told = (answer as? ApiResponse.Failure)?.itemMoved()
        val now = store.moves.tenantOf(itemId, space)
        return if (told != null) told.to.space else if (now != known) now else space
    }

    /** The tenant the page is in once [answer] to a write of it arrived. */
    private fun tenantAfter(page: KeptPage, answer: ApiResponse): String? {
        val movedTo = when (answer) {
            is ApiResponse.Success -> answer.movedTo
            is ApiResponse.Failure -> answer.movedTo
        }
        return if (movedTo == null) store.moves.tenantOf(page.itemId, page.space) else movedTo.space
    }

    /**
     * One write of [sent]; a page without a version reads the server first, as does a stale one before the [last]. It
     * [remembers] the text, unless the server is known to hold another version than [kept], which takes no save: the
     * text that may have made that version is the one to merge with then.
     */
    private suspend fun attempt(
        writing: PageWriting,
        kept: KeptPage,
        sent: SentText,
        last: Boolean,
        remembers: Boolean,
    ): Attempt {
        val etag = kept.etag ?: return rebased(writing, kept, sent)
        val page = if (remembers) store.pages.sending(writing.account, kept, sent) else kept
        return if (page == null) Attempt.Waits else written(writing, page, sent, etag, last)
    }

    /** [attempt] of [page] as it is kept while [sent] is out against [etag]. */
    private suspend fun written(
        writing: PageWriting,
        page: KeptPage,
        sent: SentText,
        etag: String,
        last: Boolean,
    ): Attempt {
        val text = sent.text
        val request = writeOf(page, text, etag)
        val sentAt = state.locked { state.freshness.signal }
        val place = placeOf(page.itemId, page.space)
        val answer = writing.sender.ask(writing.account, request)
        val now = placeOf(page.itemId, page.space).known
        return when {
            answer is ApiResponse.Success -> saved(writing.account, page, sent, answer, sentAt)
            answer.waits() -> Attempt.Waits
            answer.isGone() -> gone(writing.account, page.itemId, tenantAfter(page, answer))
            answer.refusesAViewer(page.space) -> viewerRefused(writing.account, page, text, answer)
            !answer.isStale() -> refused(writing.account, page, sent, answer.failureKind())
            last -> Attempt.Finished(RepositoryResult.Content(PageWrite.Conflict))
            // The refusal told of a move, or another request did meanwhile.
            now != place.known ->
                if (sent.follows(0)) rebasedThere(writing, page, now, followed = 0) else Attempt.Waits
            else -> rebased(writing, page, sent)
        }
    }

    /** The server refused [text] because the member is a viewer of the space the page is in. */
    private suspend fun viewerRefused(account: String, page: KeptPage, text: String, answer: ApiResponse): Attempt {
        val space = tenantAfter(page, answer)
        // A reader that goes away meanwhile leaves neither the record untold nor the page fresh.
        withContext(NonCancellable) {
            if (space != page.space) store.pages.relocate(account, listOf(page.itemId), page.space, space)
            // A page that moved may hold more than was sent: all of it leaves the page, so all of it is recorded.
            val there = store.pages.page(account, page.itemId, space) ?: page
            val request = writeOf(page, there.local ?: text, there.etag.orEmpty())
            refuse(account, there.copy(space = space), request)
            state.locked { state.freshness.forgot(account, readOf(page.itemId, space).key()) }
        }
        return Attempt.Finished(RepositoryResult.Failure(answer.failureKind()))
    }

    /**
     * The server holds [text]: it is the base, and every other kept answer turns stale. The page stays fresh unless a
     * change arrived since the write went out at [sentAt]: another member may have written the page after it.
     */
    private suspend fun saved(
        account: String,
        page: KeptPage,
        sent: SentText,
        answer: ApiResponse.Success,
        sentAt: FreshnessStamp,
    ): Attempt {
        val etag = answer.etag ?: page.etag.orEmpty()
        val space = tenantAfter(page, answer)
        if (space != page.space) store.pages.relocate(account, listOf(page.itemId), page.space, space)
        // A page that could not be moved is still where it was.
        val stayed = space != page.space && store.pages.page(account, page.itemId, page.space) != null
        val place = if (stayed) page.space else space
        store.pages.took(account, page.copy(etag = etag, space = place), sent) {
            store.queue.textSaved(account, readOf(page.itemId, space).path, place)
        }
        state.locked {
            val unchanged = state.freshness.signal == sentAt
            state.freshness.wrote()
            val key = readOf(page.itemId, space).key()
            state.freshness.kept(account, key, if (unchanged) state.freshness.signal else sentAt)
        }
        return Attempt.Saved(etag, sent.text)
    }

    /** The server no longer has the item of the page: the page is forgotten and a text it never took is listed. */
    private suspend fun gone(account: String, itemId: String, space: String?): Attempt.Finished {
        lose(account, itemId, space)
        state.locked { state.freshness.forgot(account, readOf(itemId, space).key()) }
        return Attempt.Finished(RepositoryResult.Failure(FailureKind.NOT_FOUND))
    }

    /**
     * Reads the server's text of [page] and merges [sent] with it against the base; it becomes the new base. When the
     * read [isBeforeSave], nothing is merged: the answer is whether the server has another version than the page.
     */
    private suspend fun rebased(
        writing: PageWriting,
        page: KeptPage,
        sent: SentText,
        followed: Int = 0,
        isBeforeSave: Boolean = false,
    ): Attempt {
        val place = placeOf(page.itemId, page.space)
        val request = readOf(page.itemId, page.space)
        val remote = writing.sender.send(writing.account, request)
        // The save that follows tells whether the server is there. Told already, a save without an answer would end an
        // offline state that the next try begins with, and the two would follow each other without a pause.
        if (!isBeforeSave || remote !is ApiResponse.Success) state.answered(remote)
        val to = place.after(remote)
        if (to != page.space) {
            val follows = sent.follows(followed)
            return if (follows) rebasedThere(writing, page, to, followed, isBeforeSave) else Attempt.Waits
        }
        val read = remote as? ApiResponse.Success
        val version = read?.etag
        return when {
            isBeforeSave && version != null -> Attempt.Read(page, sent, isChanged = version != page.etag)
            read != null && version != null -> {
                val remoteText = PageDocument(read.body, version)
                store.pages.rebase(writing.account, page, sent, remoteText)
                    ?.let { (rebased, next) -> Attempt.Rebased(rebased, next) } ?: Attempt.Waits
            }
            remote.waits() -> Attempt.Waits
            remote.isGone() -> gone(writing.account, page.itemId, page.space)
            else -> refused(writing.account, page, sent, remote.failureKind())
        }
    }

    /**
     * Whether a save of this text goes on where the page is now, after [followed] moves. A text that reached no file is
     * not in the page that was carried there, so only its writer has it.
     */
    private fun SentText.follows(followed: Int): Boolean = wasKept && followed < MAX_FOLLOWED_MOVES

    /** [rebased] for a page whose item is in the tenant [to] now. One that could not be carried there waits. */
    private suspend fun rebasedThere(
        writing: PageWriting,
        page: KeptPage,
        to: String?,
        followed: Int,
        isBeforeSave: Boolean = false,
    ): Attempt {
        store.pages.relocate(writing.account, listOf(page.itemId), page.space, to)
        val there = store.pages.page(writing.account, page.itemId, to)
        val isLeft = to != page.space && store.pages.page(writing.account, page.itemId, page.space) != null
        val local = there?.local
        return when {
            there == null || isLeft -> Attempt.Waits
            local == null -> Attempt.Saved(there.etag.orEmpty(), there.base.orEmpty())
            else -> rebased(writing, there, SentText(there, local), followed + 1, isBeforeSave)
        }
    }

    /**
     * The server refused the text of [sent] for [kind]: [PageWrite.Refused] when the device holds it, alone or with a
     * text that was brought into the page since, else a plain failure.
     */
    private suspend fun refused(account: String, page: KeptPage, sent: SentText, kind: FailureKind): Attempt.Finished {
        val local = store.pages.gathered(account, page.itemId, page.space).page?.local
        val isHeld = local == sent.text || (local != null && sent.wasKept)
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

    /**
     * What one write of a page, or the read before it, did: saved [Saved.text], waits for the server, ended, read the
     * server's version, or rebased onto the server's text.
     */
    private sealed interface Attempt {
        class Saved(val etag: String, val text: String) : Attempt

        data object Waits : Attempt

        class Finished(val result: RepositoryResult<PageWrite>) : Attempt

        /** The server was read before the save of [sent]; [isChanged] when it has another version than [page]. */
        class Read(val page: KeptPage, val sent: SentText, val isChanged: Boolean) : Attempt

        class Rebased(val page: KeptPage, val sent: SentText) : Attempt
    }
}

/** A read of the item [itemId] in the tenant [space] as it goes out, with the tenant the item was [known] to be in. */
private class AskedAt(val itemId: String, val space: String?, val known: String?)

/**
 * What the device holds of this page with [text] on it, answered to the writer of [writing]: also the same text is
 * [PageWrite.Merged] when the page has another version than the writer, which has to go on from that one.
 */
private fun KeptPage.held(text: String, writing: PageWriting): PageWrite {
    val isSame = text == writing.sent && etag.orEmpty() == writing.etag.orEmpty()
    return if (isSame) PageWrite.Kept else PageWrite.Merged(etag.orEmpty(), text)
}

/** The server's id of [itemId] once the queue has answered the write that made it, else [itemId] itself. */
private fun QueueState?.serverIdOf(itemId: String): String = this?.ids?.get(itemId) ?: itemId

/** Whether [itemId] is an id the device made for a write that still waits for the server. */
private fun QueueState?.waitsFor(itemId: String): Boolean = this?.writes.orEmpty().any { it.newId == itemId }

/** The request that reads the page of [itemId] in [space]; the page's freshness is found by its key. */
private fun readOf(itemId: String, space: String?) =
    ApiRequest(HttpMethod.Get, "/api/items/$itemId/page.md", space = space, followsItem = true)

/** No answer, a server error or a throttle: what can be written later, which a request held back cannot. */
private fun ApiResponse.waits(): Boolean =
    this is ApiResponse.Failure && !isHeldBack() && (status == null || kind == FailureKind.UNAVAILABLE)

/** A refusal because the version written against is not the page's any more. */
private fun ApiResponse.isStale(): Boolean =
    this is ApiResponse.Failure && (status == CONFLICT_STATUS || status == PRECONDITION_FAILED_STATUS)

/** A refusal of a text of [space], or one that followed it into a space, because the member is a viewer there. */
private fun ApiResponse.refusesAViewer(space: String?): Boolean =
    this is ApiResponse.Failure && (space != null || movedTo?.space != null) && status == FORBIDDEN_STATUS &&
        errorCode() == SPACE_READ_ONLY_CODE

/** The server does not have the item of the page (any more). */
private fun ApiResponse.isGone(): Boolean = this is ApiResponse.Failure && status == NOT_FOUND_STATUS

private fun ApiResponse.failureKind(): FailureKind = (this as? ApiResponse.Failure)?.kind ?: FailureKind.INVALID_DATA
