package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.SessionUser
import io.ktor.http.HttpMethod
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull

/** At most this many answers are kept per account; the least recently used one goes first. */
internal const val MAX_KEPT_ANSWERS = 2000

/** An answer whose body is longer than this many bytes of UTF-8 is not kept; the one kept before it stays. */
internal const val MAX_KEPT_ANSWER_BYTES = 1_048_576

/** How many kept answers the store holds decoded in memory; the others are read from their files again. */
private const val MEMORY_ANSWERS = 200

internal const val OFFLINE_FILE_VERSION = 1
private const val ROOT = "offline"
private const val ANSWERS = "answers"
private const val INDEX = "index.json"
private const val PERSON = "session.json"
private const val SPACES = "spaces.json"
private const val SCHEMA_PATH = "/api/schema"
private const val UTF8_MAX_BYTES_PER_CHAR = 4
private const val FNV_OFFSET = -0x340d631b7bdddcdbL
private const val FNV_PRIME = 0x100000001b3L
private const val BYTE_MASK = 0xffL
private const val HEX_RADIX = 16

/**
 * An answer of the server as the device keeps it: the status, body and `ETag` of an [ApiResponse.Success], and how many
 * queued writes the server had acknowledged ([QueueState.acknowledged]) when its request went out, so the writes
 * acknowledged later are still shown in it ([QueuedViews]). [firstAcknowledged] is that number for the first read that
 * brought this body: a screen may still show the answer as it was then, whatever later reads of the same body raised
 * [acknowledged] to.
 */
internal data class KeptAnswer(
    val status: Int,
    val body: String,
    val etag: String?,
    val acknowledged: Long = 0,
    val firstAcknowledged: Long = acknowledged,
) {
    fun toResponse(): ApiResponse.Success = ApiResponse.Success(status, body, etag)

    /** Whether [other] answers the same as this one, whenever their requests went out. */
    fun sameAs(other: KeptAnswer?): Boolean =
        other != null && status == other.status && body == other.body && etag == other.etag
}

/** The body of a kept answer that names an item, and how many writes were acknowledged when it was first read. */
internal class KeptBody(val root: JsonElement, val since: Long)

/**
 * What the device keeps for the signed-in account, in a directory the system does not empty: under
 * `directory/offline/<account>`, one directory per account named by [accountKey] (a SHA-1 of the server and the
 * session token), JSON files written with [writeCacheFile]
 * (docs/adr/2026-12-16-mobile-a-change-makes-stale-only-the-kept-answers-it-can-affect.md).
 * [answers] holds the answers of the offline
 * set, [people] the person the server last confirmed for the session, [queue] the writes waiting for the server
 * (docs/adr/2026-11-23-mobile-writes-wait-in-an-ordered-queue-without-a-connection.md), [pages] the note pages
 * (docs/adr/2026-11-23-note-edits-merge-three-ways-and-wait-on-the-device.md), [appModules] the app modules the device
 * last learned (docs/adr/2026-12-12-mobile-the-first-load-after-a-launch-compares-with-the-list-the-device-kept.md).
 *
 * Keeping anything for one account removes the directories of every other. [clear] removes everything, and an
 * account it ended keeps nothing afterwards, so an answer arriving late for a session that ended is dropped. Every
 * call takes the store's one lock and runs on [dispatcher], so the windows of the process, which share one store per
 * directory through [OfflineLayer.shared], never interleave their reads, writes and clears.
 */
@Suppress("TooManyFunctions") // The one owner of the directory: what changes several kinds of files is here.
internal class OfflineStore(
    directory: String,
    val dispatcher: CoroutineDispatcher = Dispatchers.Default,
    maxAnswers: Int = MAX_KEPT_ANSWERS,
) {
    /** The data directory the store keeps its `offline` directory in. */
    val directory = directory.trimEnd('/')
    val root = "${this.directory}/$ROOT"

    /**
     * How every kept file is written and read. A field the app does not know is skipped: an unreadable file is taken
     * for none, and what the person wrote would go with it. The releases up to v0.2.2 refuse such a file, so what they
     * do not know stays out of the files they read.
     */
    val json = Json {
        encodeDefaults = true
        ignoreUnknownKeys = true
    }
    private val lock = Mutex()

    /** The account the memory of the parts belongs to. */
    private var current: String? = null

    /** Whether the directories of the other accounts were removed since [current] was set. */
    private var othersRemoved = false
    private val ended = HashSet<String>()

    /**
     * How many times [clearAnswers] ran, which is how many app module switches the windows of the process learned of
     * ([AuthenticatedApi.appModuleSwitches]). Read it inside [using], or through [answersClearedNow], never without the
     * lock: a request that went out under a number lower than this one answers what the clear removed.
     */
    var answersCleared = 0L
        private set

    /** How many times each space was forgotten ([forgetSpace]). */
    private val losses = HashMap<String, Long>()

    /** Where the items that moved are now, in memory, reset with the queue. */
    val moves = KeptMoves()

    /** Runs before each write and deletion of the queue, a page or the list of spaces; a test ends the process here. */
    var beforeFileChange: () -> Unit = {}

    fun write(path: String, text: String): Boolean {
        beforeFileChange()
        return writeCacheFile(path, text)
    }

    fun delete(path: String) {
        beforeFileChange()
        deleteCachePath(path)
    }

    /**
     * [answersCleared] for what is kept of [space], raised by each loss of it too: a request of the space that went out
     * under a lower number answers what the clear or the loss removed. Read it as [answersCleared].
     */
    fun clearedOf(space: String?): Long = answersCleared + (losses[space] ?: 0)

    /**
     * The app modules the windows of the process last learned, stamped with the count they hold under
     * ([answersCleared]); a single list that every window of the process shares, as it shares the count
     * ([LoadedAppModules]).
     */
    val loadedAppModules = LoadedListRef()

    val answers = KeptAnswers(this, maxAnswers)
    val people = KeptPeople(this)
    val queue = KeptQueue(this)
    val pages = KeptPages(this)
    val appModules = KeptAppModules(this)
    val spaces = KeptSpaces(this)

    /**
     * Runs [block] for [account] with the lock held, on [dispatcher]; `null` without running it when the account's
     * session ended. With [keeping], the directories of every other account are removed first.
     */
    suspend fun <T> using(account: String, keeping: Boolean, block: () -> T): T? = withContext(dispatcher) {
        lock.withLock {
            if (account in ended) return@withLock null
            if (current != account) {
                current = account
                othersRemoved = false
                answers.reset()
                queue.reset()
                spaces.reset()
                moves.clear()
                pages.used(account)
            }
            if (keeping && !othersRemoved) {
                listCacheDirectory(root).filter { it != account }.forEach { deleteCachePath("$root/$it") }
                othersRemoved = true
            }
            try {
                block()
            } finally {
                pages.tellUnsent()
            }
        }
    }

    /** [answersCleared] for a reader that holds no lock, which sends its request under the number it gets. */
    suspend fun answersClearedNow(): Long = lock.withLock { answersCleared }

    /** [clearedOf] for a reader that holds no lock, which sends its request under the number it gets. */
    suspend fun clearedNow(space: String?): Long = lock.withLock { clearedOf(space) }

    /**
     * Removes what the server answered and the device kept for every account: the answers, and the pages that hold no
     * local text; the lists of app modules kept say that every app module may be on ([KeptAppModules.distrust]). The
     * queue, the pages with a local text the server does not have yet, and the person stay. The
     * account in use goes on keeping answers and pages, except for those whose request went out before the clear
     * ([KeptAnswers.keep], [KeptPages.keep]). The count and the removal happen under one hold of the lock, so a reader
     * of the count ([answersClearedNow]) never sees the new number before the removal is done. Answers the new count.
     */
    suspend fun clearAnswers(): Long = withContext(dispatcher) {
        lock.withLock {
            answersCleared += 1
            answers.reset()
            listCacheDirectory(root).forEach { deleteCachePath("$root/$it/$ANSWERS") }
            pages.removeServerCopies()
            appModules.distrust()
            answersCleared
        }
    }

    /**
     * Removes what is kept of the space [space], which the person is not a member of any more: its answers, its pages,
     * what [KeptQueue.dropSpace] removes, whose result it answers, and last its place among [spaces]. What the person
     * wrote in a page and the server never took is listed, and the queue file holds that list before a page file is
     * deleted; a queue file that cannot be written keeps the pages and the place, for the next read of the list to
     * find. All of it happens under one hold of the lock, so whatever is kept of the space afterwards is noted in
     * [spaces] again. What a request that went out before answers is not kept ([clearedOf]).
     */
    suspend fun forgetSpace(
        account: String,
        space: String,
        kind: FailureKind,
        at: String,
        answered: Set<String> = emptySet(),
    ): Pair<QueueState, List<String>>? = using(account, keeping = true) {
        losses[space] = (losses[space] ?: 0) + 1
        answers.forgetSpace(account, space)
        val dropped = queue.dropSpace(account, space, kind, at, pages.lostTexts(account, space, at), answered)
        if (!queue.unwritten) {
            pages.forgetSpace(account, space)
            spaces.forget(account, space)
        }
        dropped
    }

    /**
     * Deletes every kept answer of the space [space] whose request or body names one of [ids], and every one [also]
     * picks by its key and body, for what left the space and must not stay on the device. What a request of the space
     * that went out before answers is not kept then ([clearedOf]).
     */
    suspend fun purge(
        account: String,
        space: String,
        ids: Set<String>,
        also: (key: String, body: String) -> Boolean = { _, _ -> false },
    ) {
        using(account, keeping = false) {
            val removed = answers.removeWhere(account, space) { key, body ->
                ids.any { it in key || it in body } || also(key, body)
            }
            if (removed || ids.isNotEmpty()) losses[space] = (losses[space] ?: 0) + 1
        }
    }

    /** What a request of the space [space] that already went out answers is not kept ([clearedOf]). */
    suspend fun dropAnswersOnTheWay(account: String, space: String) {
        using(account, keeping = false) { losses[space] = (losses[space] ?: 0) + 1 }
    }

    /** The request key and body of every kept answer of the space [space]. */
    suspend fun answersOf(account: String, space: String): List<Pair<String, String>> =
        using(account, keeping = false) { answers.ofSpace(account, space) }.orEmpty()

    /**
     * The shared project of the space [space] came back to the tenant [to]: every write shown in the space is shown
     * there, each page with a text the server does not hold, or of which [to] keeps a copy too, moves there
     * ([KeptPages.returned]), and the rest of what is kept of the space is removed, but for its kept schema, which
     * translates the ids of its databases. No write is dropped. The space stays among [spaces] while a page could
     * not be moved, for the next read of the list to try again.
     */
    suspend fun moveSpace(account: String, space: String, to: String?, projectId: String): QueueState? =
        using(account, keeping = true) {
            losses[space] = (losses[space] ?: 0) + 1
            val moved = queue.returned(account, space, to)
            val allPages = pages.returned(account, space, to)
            answers.forgetSpace(account, space, keeping = ApiRequest(HttpMethod.Get, SCHEMA_PATH, space = space).key())
            if (allPages && !queue.unwritten) spaces.forget(account, space)
            moves.returned(space, to, projectId)
            moved
        }

    /** What waits and what is kept of the item [itemId] of the tenant [from] is shown and kept in [to]. */
    suspend fun move(account: String, itemId: String, from: String?, to: String?): QueueState? =
        using(account, keeping = true) {
            val moved = queue.moved(account, itemId, from, to)
            val madeIds = moved.ids.filterValues { it == itemId }.keys
            (madeIds + itemId).forEach { pages.moved(account, it, from, to) }
            moved
        }

    /**
     * Removes the page of [itemId] in [space], whose item the server does not have any more. A text the server never
     * took is listed first, unless the person deleted the item here. `null` when the account's session ended.
     */
    suspend fun losePage(account: String, itemId: String, space: String?, at: String): QueueState? =
        using(account, keeping = true) { losePageNow(account, itemId, space, at) }

    private fun losePageNow(account: String, itemId: String, space: String?, at: String): QueueState {
        val lost = pages.lostText(account, itemId, space, at).takeUnless { queue.deletes(account, itemId) }
        val next = lost?.let { queue.record(account, it) }
        if (lost == null || !queue.unwritten) pages.delete(account, itemId, space)
        return next ?: queue.stateNow(account)
    }

    /**
     * Removes the item [itemId], which is gone from the tenant [space], from everything the device keeps of it, under
     * one hold of the lock: its page ([losePage]), the acknowledged writes made to it, and what the kept answers hold
     * of it ([leftWithout]). The writes of it that wait stay. What a request of the space that went out before answers
     * is not kept ([clearedOf]). Nothing is removed for an id the device made and the server does not have yet. Answers
     * the queue and whether anything was removed; `null` when nothing was to be done.
     */
    suspend fun removeItem(account: String, itemId: String, space: String?, at: String): Pair<QueueState, Boolean>? =
        using(account, keeping = true) {
            if (itemId in queue.unmade(account)) return@using null
            space?.let { losses[it] = (losses[it] ?: 0) + 1 }
            val paged = pages.holds(account, itemId, space)
            losePageNow(account, itemId, space, at)
            val settled = queue.forgetSettled(account, itemId, space)
            val answered = answers.takeOut(account, itemId, space)
            queue.stateNow(account) to (paged || settled || answered)
        }

    /** Whether the device keeps an answer or a page of the tenant [space] that holds the item [itemId]. */
    suspend fun keeps(account: String, itemId: String, space: String?): Boolean =
        using(account, keeping = false) {
            pages.holds(account, itemId, space) || answers.holds(account, itemId, space)
        } == true

    /** An item of a write or a page shown in [space] that the server knows, the oldest write first. */
    suspend fun itemShownIn(account: String, space: String): String? =
        using(account, keeping = false) {
            queue.itemShownIn(account, space) ?: pages.itemIn(account, space, queue.unmade(account))
        }

    /** Removes everything the device keeps for every account; the account in use keeps nothing afterwards. */
    suspend fun clear() = withContext(dispatcher) {
        lock.withLock {
            current?.let(ended::add)
            current = null
            othersRemoved = false
            answers.reset()
            queue.reset()
            spaces.reset()
            moves.clear()
            pages.reset()
            pages.tellUnsent()
            deleteCachePath(root)
        }
    }
}

/**
 * The answers of the offline set: one file per answer under `<account>/answers/`, named by a 64-bit FNV-1a hash of its
 * request key, repeating the key, the account and a version; a file that does not match them, or cannot be decoded,
 * reads as nothing and is deleted. An index lists the files most recently kept first: at most [maxAnswers] are kept
 * and the files that fall off its end are deleted. The last [MEMORY_ANSWERS] answers used stay decoded in memory.
 */
@Suppress("TooManyFunctions") // The one owner of the kept answer files: each way it changes them is a function.
internal class KeptAnswers(private val store: OfflineStore, private val maxAnswers: Int) {
    /** Decoded answers by request key, least recently used first. */
    private val memory = LinkedHashMap<String, KeptAnswer>()

    /** The answer files of the account in use, most recently kept first; `null` until read from its index. */
    private var index: MutableList<String>? = null

    /** The order of the request that the kept list of the shared spaces answered. */
    private var listOrder = 0L

    /** The answer kept for [key], or `null`. */
    suspend fun answer(account: String, key: String): KeptAnswer? =
        store.using(account, keeping = false) { answerNow(account, key) }

    /** [answer] for a caller that holds the store's lock. */
    private fun answerNow(account: String, key: String): KeptAnswer? {
        val held = memory[key] ?: readAnswer(account, key)
        return held?.also { remember(key, it) }
    }

    private fun readAnswer(account: String, key: String): KeptAnswer? {
        val path = path(account, keptAnswerFileName(key))
        val text = readCacheFile(path) ?: return null
        val file = decodeOrNull { store.json.decodeFromString(KeptAnswerFile.serializer(), text) }
        val answer = file?.takeIf { it.belongsTo(account, key) }?.toAnswer()
        if (answer == null) deleteCachePath(path)
        return answer
    }

    /**
     * Keeps [answer] for [key] and tells whether it is kept; an answer too long to keep, or one that cannot be written,
     * leaves the one kept before. With [clears], the [OfflineStore.clearedOf] its request went out under, an
     * answer is not kept when the answers were cleared since: it may hold what the clear removed. Nor is a list of the
     * shared spaces whose request went out before the one of the list kept, told by their [order] (the named changes
     * before each, [FreshnessStamp.named]): it may name a space that was lost since. A catalog page, kept or not, tells
     * which databases the app modules own ([KeptAppModules.learnOwned]), which a clear of the answers does not make
     * untrue.
     */
    suspend fun keep(
        account: String,
        key: String,
        answer: KeptAnswer,
        clears: Long? = null,
        order: Long = 0,
    ): Boolean {
        if (answer.isTooLong()) return false
        return store.using(account, keeping = true) {
            if (isCatalogKey(key)) store.appModules.learnOwned(account, answer.body)
            val space = keptSpaceOf(key)
            if (clears != null && clears != store.clearedOf(space)) return@using false
            if (key == SPACES_KEY && order < listOrder) return@using false
            space?.let { store.spaces.note(account, it) }
            // Read before the file is written: reading the index deletes the files it does not name.
            val names = indexOf(account)
            val name = keptAnswerFileName(key)
            // The same answer read again, as the reads behind an answer given at once mostly bring, is already on
            // disk: only its place in the index moves. The disk may then name fewer acknowledged writes than memory,
            // which after a restart only shows writes the answer already holds once more.
            val before = answerNow(account, key)?.takeIf { answer.sameAs(it) && name in names }
            val unchanged = before != null
            val since = before?.firstAcknowledged ?: answer.acknowledged
            val file = KeptAnswerFile(
                OFFLINE_FILE_VERSION,
                account,
                key,
                answer.status,
                answer.body,
                answer.etag,
                answer.acknowledged,
                since,
            )
            val kept = unchanged ||
                writeCacheFile(path(account, name), store.json.encodeToString(KeptAnswerFile.serializer(), file))
            if (kept) {
                if (key == SPACES_KEY) listOrder = order
                remember(key, answer.copy(firstAcknowledged = since))
                names.remove(name)
                names.add(0, name)
                while (names.size > maxAnswers) deleteCachePath(path(account, names.removeAt(names.lastIndex)))
                writeIndex(account, names)
            }
            kept
        } == true
    }

    /** Removes the answer kept for [key]. */
    suspend fun forget(account: String, key: String) {
        store.using(account, keeping = false) {
            memory.remove(key)
            val name = keptAnswerFileName(key)
            deleteCachePath(path(account, name))
            val names = indexOf(account)
            if (names.remove(name)) writeIndex(account, names)
        }
    }

    /**
     * The newest kept JSON object with the id [id] that has `properties` (an item as the answers carry it), with
     * [whole] one that also names its `databaseId` ([itemWithId]), among the answers of the tenant [space] names (the
     * personal tenant for `null`): from the answers held in memory, the most recently used first, then from the files
     * of the index, the most recently kept first; `null` when no kept answer holds one.
     */
    suspend fun newestObject(
        account: String,
        id: String,
        space: String? = null,
        whole: Boolean = false,
    ): JsonObject? = store.using(account, keeping = false) {
        val prefix = spaceFilePrefix(space)
        memory.entries.reversed().firstNotNullOfOrNull { (key, answer) ->
            answer.takeIf { keptSpaceOf(key) == space }?.let { parsed(it.body)?.itemWithId(id, whole) }
        } ?: indexOf(account).filter { name -> ofTenant(name, prefix) }.firstNotNullOfOrNull { name ->
            readCacheFile(path(account, name))
                ?.let { text -> decodeOrNull { store.json.decodeFromString(KeptAnswerFile.serializer(), text) } }
                ?.takeIf { it.account == account }
                ?.let { parsed(it.body)?.itemWithId(id, whole) }
        }
    }

    /**
     * The kept answers of the tenant [space] whose body holds the text [id], the most recently kept first, each read
     * when the sequence reaches it. Called, and walked, with the store's lock held.
     */
    fun naming(account: String, id: String, space: String?): Sequence<KeptBody> {
        val prefix = spaceFilePrefix(space)
        val held = memory.entries.filter { keptSpaceOf(it.key) == space }
            .associate { (key, answer) -> keptAnswerFileName(key) to answer }
        return indexOf(account).toList().asSequence().filter { ofTenant(it, prefix) }.mapNotNull { name ->
            val answer = held[name] ?: readCacheFile(path(account, name))?.takeIf { id in it }
                ?.let { text -> decodeOrNull { store.json.decodeFromString(KeptAnswerFile.serializer(), text) } }
                ?.takeIf { it.account == account && it.version == OFFLINE_FILE_VERSION }?.toAnswer()
            answer?.takeIf { id in it.body }?.let { kept ->
                parsed(kept.body)?.let { KeptBody(it, kept.firstAcknowledged) }
            }
        }
    }

    /** Whether a kept answer of the tenant [space] holds the item [itemId]; called with the store's lock held. */
    fun holds(account: String, itemId: String, space: String?): Boolean = tenantNames(account, space).any { name ->
        val file = fileOf(account, name)
        val path = file?.let { requestPathOf(it.key) }
        path != null && leftWithout(path, file.body, itemId) != Left.Unchanged
    }

    /**
     * Takes the item [itemId] out of every answer kept for the tenant [space] ([leftWithout]), in memory and on disk,
     * and tells whether one held it; an answer that cannot be written again is removed. Called with the store's lock
     * held.
     */
    fun takeOut(account: String, itemId: String, space: String?): Boolean {
        val removed = mutableSetOf<String>()
        var rewritten = false
        tenantNames(account, space).forEach { name ->
            val file = fileOf(account, name) ?: return@forEach
            val path = requestPathOf(file.key) ?: return@forEach
            when (val left = leftWithout(path, file.body, itemId)) {
                Left.Unchanged -> Unit
                Left.Removed -> removed += name
                is Left.Rewritten ->
                    if (rewrite(account, name, file.copy(body = left.body))) rewritten = true else removed += name
            }
        }
        drop(account, removed)
        return rewritten || removed.isNotEmpty()
    }

    /** Writes [file] again under [name], also over the answer held in memory; `false` when it cannot be written. */
    private fun rewrite(account: String, name: String, file: KeptAnswerFile): Boolean {
        val text = store.json.encodeToString(KeptAnswerFile.serializer(), file)
        val written = writeCacheFile(path(account, name), text)
        if (written) memory[file.key]?.let { memory[file.key] = it.copy(body = file.body) }
        return written
    }

    /** The request key and body of each answer kept for the tenant [space], the most recently kept first. */
    fun ofTenantNow(account: String, space: String?): List<Pair<String, String>> =
        tenantNames(account, space).mapNotNull { keyAndBody(account, it) }

    private fun tenantNames(account: String, space: String?): List<String> {
        val prefix = spaceFilePrefix(space)
        return indexOf(account).filter { ofTenant(it, prefix) }
    }

    private fun fileOf(account: String, name: String): KeptAnswerFile? = readCacheFile(path(account, name))
        ?.let { text -> decodeOrNull { store.json.decodeFromString(KeptAnswerFile.serializer(), text) } }
        ?.takeIf { it.account == account && it.version == OFFLINE_FILE_VERSION }

    private fun drop(account: String, removed: Set<String>) {
        val names = indexOf(account)
        memory.keys.removeAll { keptAnswerFileName(it) in removed }
        removed.forEach { deleteCachePath(path(account, it)) }
        if (names.removeAll(removed)) writeIndex(account, names)
    }

    /** The request key and body of each answer kept for the space [space]; called with the store's lock held. */
    fun ofSpace(account: String, space: String): List<Pair<String, String>> {
        val prefix = spaceFilePrefix(space)
        return indexOf(account).filter { it.startsWith(prefix) }.mapNotNull { name -> keyAndBody(account, name) }
    }

    /**
     * Removes the answers kept for the space [space] that [doomed] picks by key and body, from memory and from disk,
     * and tells whether there was one; called with the store's lock held.
     */
    fun removeWhere(account: String, space: String, doomed: (String, String) -> Boolean): Boolean {
        val prefix = spaceFilePrefix(space)
        val names = indexOf(account)
        val removed = names.filter { name ->
            name.startsWith(prefix) && keyAndBody(account, name)?.let { (key, body) -> doomed(key, body) } == true
        }.toSet()
        drop(account, removed)
        return removed.isNotEmpty()
    }

    private fun keyAndBody(account: String, name: String): Pair<String, String>? = readCacheFile(path(account, name))
        ?.let { text -> decodeOrNull { store.json.decodeFromString(KeptAnswerFile.serializer(), text) } }
        ?.takeIf { it.account == account }
        ?.let { it.key to it.body }

    /**
     * Removes every answer kept for the space [space] ([keptSpaceOf]) but the one of the key [keeping], from memory
     * and from disk; called with the store's lock held.
     */
    fun forgetSpace(account: String, space: String, keeping: String? = null) {
        memory.keys.removeAll { keptSpaceOf(it) == space && it != keeping }
        val prefix = spaceFilePrefix(space)
        val names = indexOf(account)
        val doomed = names.filter { it.startsWith(prefix) && it != keeping?.let(::keptAnswerFileName) }
        doomed.forEach { deleteCachePath(path(account, it)) }
        if (names.removeAll(doomed.toSet())) writeIndex(account, names)
    }

    /** Whether the answer file [name] is one of the tenant whose files start with [prefix] (none for the personal). */
    private fun ofTenant(name: String, prefix: String): Boolean =
        if (prefix.isEmpty()) !name.startsWith(SPACE_FILE_MARK) else name.startsWith(prefix)

    /** Forgets what is held in memory; called by the store, with its lock held, when the account changes or ends. */
    fun reset() {
        memory.clear()
        index = null
        listOrder = 0
    }

    private fun remember(key: String, answer: KeptAnswer) {
        memory.remove(key)
        memory[key] = answer
        while (memory.size > MEMORY_ANSWERS) memory.remove(memory.keys.first())
    }

    /**
     * The index of [account], read once; files the index does not name (a failed index write) are deleted then, so
     * nothing stays that eviction would never reach.
     */
    private fun indexOf(account: String): MutableList<String> {
        index?.let { return it }
        val read = readCacheFile("${store.root}/$account/$ANSWERS/$INDEX")
            ?.let { text -> decodeOrNull { store.json.decodeFromString(KeptIndexFile.serializer(), text) } }
            ?.names.orEmpty()
        val names = read.distinct().toMutableList()
        listCacheDirectory("${store.root}/$account/$ANSWERS")
            .filter { it != INDEX && it.endsWith(".json") && it !in names }
            .forEach { deleteCachePath(path(account, it)) }
        index = names
        return names
    }

    private fun writeIndex(account: String, names: List<String>) {
        val text = store.json.encodeToString(KeptIndexFile.serializer(), KeptIndexFile(names))
        writeCacheFile("${store.root}/$account/$ANSWERS/$INDEX", text)
    }

    private fun path(account: String, name: String) = "${store.root}/$account/$ANSWERS/$name"
}

/**
 * The person the server last confirmed for the session of an account, in `<account>/session.json`, so the app can
 * open signed in without a connection; a file that does not match the account or version, or cannot be decoded,
 * reads as nothing and is deleted.
 */
internal class KeptPeople(private val store: OfflineStore) {
    /** The kept person of [account], or `null`. */
    suspend fun person(account: String): SessionUser? = store.using(account, keeping = false) {
        val path = "${store.root}/$account/$PERSON"
        val text = readCacheFile(path) ?: return@using null
        val file = decodeOrNull { store.json.decodeFromString(KeptPersonFile.serializer(), text) }
        if (file == null || file.version != OFFLINE_FILE_VERSION || file.account != account) {
            deleteCachePath(path)
            return@using null
        }
        SessionUser(file.id, file.email, file.locale, file.role, file.displayName)
    }

    /** Keeps [person] as the one the server confirmed for the session of [account]. */
    suspend fun keep(account: String, person: SessionUser) {
        store.using(account, keeping = true) {
            val file = KeptPersonFile(
                OFFLINE_FILE_VERSION,
                account,
                person.id,
                person.email,
                person.locale,
                person.role,
                person.displayName,
            )
            val text = store.json.encodeToString(KeptPersonFile.serializer(), file)
            writeCacheFile("${store.root}/$account/$PERSON", text)
        }
    }
}

private fun parsed(body: String): JsonElement? = decodeOrNull { Json.parseToJsonElement(body) }

private fun KeptAnswer.isTooLong(): Boolean =
    body.length > MAX_KEPT_ANSWER_BYTES / UTF8_MAX_BYTES_PER_CHAR &&
        body.encodeToByteArray().size > MAX_KEPT_ANSWER_BYTES

/**
 * A 64-bit FNV-1a hash of [key]; the file holds the key, so two keys never share a file's content. The name of a space's
 * file ([keptSpaceOf]) starts with [spaceFilePrefix], so a space's files are found without reading them.
 */
internal fun keptAnswerFileName(key: String): String = keptFileName(keptSpaceOf(key), key)

/** The file name of what is kept under [name] for the tenant [space]: [spaceFilePrefix] and a hash of [name]. */
internal fun keptFileName(space: String?, name: String): String = "${spaceFilePrefix(space)}${fnv(name)}.json"

private const val SPACE_FILE_MARK = "s"

/** What the names of a space's files start with: a mark and a hash of its id; none for the personal tenant. */
internal fun spaceFilePrefix(space: String?): String = space?.let { "$SPACE_FILE_MARK${fnv(it)}-" }.orEmpty()

private fun fnv(text: String): String {
    var hash = FNV_OFFSET
    text.encodeToByteArray().forEach { byte -> hash = (hash xor (byte.toLong() and BYTE_MASK)) * FNV_PRIME }
    return hash.toULong().toString(HEX_RADIX)
}

private inline fun <T> decodeOrNull(decode: () -> T): T? = try {
    decode()
} catch (_: SerializationException) {
    null
} catch (_: IllegalArgumentException) {
    null
}

@Serializable
private data class KeptIndexFile(val names: List<String>)

@Serializable
private data class KeptAnswerFile(
    val version: Int,
    val account: String,
    val key: String,
    val status: Int,
    val body: String,
    val etag: String? = null,
    val acknowledged: Long = 0,
    /** [KeptAnswer.firstAcknowledged]; `null` in a file written before it was kept, whose answer counts from this read. */
    val firstAcknowledged: Long? = null,
) {
    fun belongsTo(account: String, key: String) =
        version == OFFLINE_FILE_VERSION && this.account == account && this.key == key

    fun toAnswer() = KeptAnswer(status, body, etag, acknowledged, firstAcknowledged ?: acknowledged)
}

/** Whether [key], a request key ([ApiRequest.key]), is the one of a personal `GET /api/databases`, whatever its query. */
private fun isCatalogKey(key: String): Boolean {
    val request = parsed(key) as? JsonArray ?: return false
    fun part(index: Int) = (request.getOrNull(index) as? JsonPrimitive)?.contentOrNull
    return part(0) == "GET" && part(1) == "/api/databases" && requestSpaceOf(key) == null
}

/**
 * The ids of the shared spaces the device keeps something of for an account, in `<account>/spaces.json`, so what a
 * space the person lost left on the device is found without reading every kept file; with them the root project of
 * each space the list of spaces named one for, which tells where a space that is not listed any more went, and that
 * project's name, to tell of its loss with. A file that
 * does not match the account or version, or cannot be decoded, reads as none.
 */
internal class KeptSpaces(private val store: OfflineStore) {
    private var held: KeptSpacesFile? = null

    // The names of forgotten spaces, for the other windows of the process, which learn of the same loss later.
    private val forgottenNames = mutableMapOf<String, String>()

    /** The spaces [account] keeps something of. */
    suspend fun of(account: String): Set<String> =
        store.using(account, keeping = false) { load(account).ids.toSet() }.orEmpty()

    /** The root project of the shared project of [space], if the list of spaces named it. */
    suspend fun project(account: String, space: String): String? =
        store.using(account, keeping = false) { load(account).projects[space] }

    /** The name of the root project of [space], if the list of spaces named it, also after [forget]. */
    suspend fun projectName(account: String, space: String): String? =
        store.using(account, keeping = false) { load(account).projectNames[space] ?: forgottenNames[space] }

    /** Records the root project of each space of [projects], with its name of [names]. */
    suspend fun noteProjects(account: String, projects: Map<String, String>, names: Map<String, String>) {
        store.using(account, keeping = true) {
            val file = load(account)
            val next = file.copy(projects = file.projects + projects, projectNames = file.projectNames + names)
            if (next != file) write(account, next)
        }
    }

    /** Records that something is kept for [space]; called with the store's lock held. */
    fun note(account: String, space: String) {
        val file = load(account)
        if (space !in file.ids) write(account, file.copy(ids = (file.ids + space).sorted()))
    }

    /** Records that nothing is kept for [space] any more; called with the store's lock held. */
    fun forget(account: String, space: String) {
        val file = load(account)
        file.projectNames[space]?.let { forgottenNames[space] = it }
        if (space in file.ids || space in file.projects || space in file.projectNames) {
            write(
                account,
                file.copy(
                    ids = file.ids - space,
                    projects = file.projects - space,
                    projectNames = file.projectNames - space,
                ),
            )
        }
    }

    /** Forgets what is held in memory; called by the store, with its lock held, when the account changes or ends. */
    fun reset() {
        held = null
        forgottenNames.clear()
    }

    private fun load(account: String): KeptSpacesFile {
        held?.let { return it }
        val file = readCacheFile("${store.root}/$account/$SPACES")?.let { text ->
            decodeOrNull { store.json.decodeFromString(KeptSpacesFile.serializer(), text) }
        }?.takeIf { it.version == OFFLINE_FILE_VERSION && it.account == account }
        val read = file ?: KeptSpacesFile(OFFLINE_FILE_VERSION, account)
        held = read
        return read
    }

    private fun write(account: String, file: KeptSpacesFile) {
        held = file
        store.write("${store.root}/$account/$SPACES", store.json.encodeToString(KeptSpacesFile.serializer(), file))
    }
}

@Serializable
private data class KeptSpacesFile(
    val version: Int,
    val account: String,
    val ids: List<String> = emptyList(),
    val projects: Map<String, String> = emptyMap(),
    val projectNames: Map<String, String> = emptyMap(),
)

@Serializable
private data class KeptPersonFile(
    val version: Int,
    val account: String,
    val id: String,
    val email: String,
    val locale: String,
    val role: String,
    val displayName: String? = null,
)
