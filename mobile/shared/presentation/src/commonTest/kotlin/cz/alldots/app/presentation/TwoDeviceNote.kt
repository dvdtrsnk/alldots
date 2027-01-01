package cz.alldots.app.presentation

import cz.alldots.app.domain.PageDocument
import cz.alldots.app.domain.PageWrite
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.note.NoteMerge
import cz.alldots.app.domain.note.NotePageInfo
import cz.alldots.app.domain.note.NotePageRepository
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlin.random.Random

/** One page on a server that takes a write only against its version and tells every device of each, late and unordered. */
internal class SharedNoteServer(var page: String, private val scope: CoroutineScope, private val random: Random) {
    private var version = 1
    private val listeners = mutableListOf<suspend () -> Unit>()

    suspend fun travel() = delay(random.nextLong(MAX_TRAVEL))

    fun listen(told: suspend () -> Unit) {
        listeners += told
    }

    fun read(): Pair<String, Int> = page to version

    /** The new version, or `null` when [against] is not the version of the page. */
    fun write(markdown: String, against: Int): Int? {
        if (against != version) return null
        page = markdown
        version += 1
        listeners.forEach { told ->
            scope.launch {
                travel()
                told()
            }
        }
        return version
    }

    private companion object {
        const val MAX_TRAVEL = 400L
    }
}

/**
 * The page as one device reads and writes it: one request at a time, the copy it holds answered until the server tells
 * of a change, and a write against an old version merged three ways, as `OfflinePages` does, up to [maxRounds] times before
 * it answers a conflict.
 */
internal class DeviceNotePages(private val server: SharedNoteServer, private val maxRounds: Int) : NotePageRepository {
    val changes = MutableSharedFlow<String>(extraBufferCapacity = 64)
    private val lock = Mutex()
    private var base = ""
    private var local: String? = null
    private var version = 0
    private var signal = 0
    private var keptAt = -1

    init {
        server.listen {
            signal += 1
            changes.emit("p1")
        }
    }

    override suspend fun read(itemId: String): RepositoryResult<PageDocument> = heldBack() ?: lock.withLock {
        val waiting = local
        if (waiting != null) push(waiting, waiting) else if (keptAt != signal) fetch()
        RepositoryResult.Content(PageDocument(local ?: base, "$version", onServer = base))
    }

    override fun author(): String? = "me"

    override suspend fun replace(
        itemId: String,
        markdown: String,
        etag: String,
        base: String,
        author: String?,
    ): RepositoryResult<PageWrite> = heldBack() ?: lock.withLock {
        val current = local ?: this.base
        val text = if (current == base) markdown else NoteMerge.merge(base, markdown, current)
        push(text, markdown)
    }

    private suspend fun push(first: String, sent: String): RepositoryResult<PageWrite> {
        var text = first
        var rounds = 0
        while (true) {
            local = text
            val sentAt = signal
            server.travel()
            val written = server.write(text, version)
            server.travel()
            if (written != null) {
                this.base = text
                version = written
                keptAt = sentAt
                local = null
                break
            }
            if (rounds == maxRounds) return RepositoryResult.Content(PageWrite.Conflict)
            val before = this.base
            fetch()
            rounds += 1
            text = NoteMerge.merge(before, text, this.base)
        }
        return RepositoryResult.Content(
            if (text == sent) PageWrite.Saved("$version") else PageWrite.Merged("$version", text),
        )
    }

    private suspend fun fetch() {
        val sentAt = signal
        server.travel()
        val (page, held) = server.read()
        server.travel()
        base = page
        version = held
        keptAt = sentAt
    }

    override suspend fun info(itemId: String): RepositoryResult<NotePageInfo> =
        heldBack() ?: RepositoryResult.Content(NotePageInfo("Note", emptyList(), "2026-11-01T10:00:00Z", emptyList()))

    override suspend fun subpageFromBlock(itemId: String, blockId: String) =
        heldBack() ?: RepositoryResult.Content(null)

    override suspend fun duplicateSubpage(pageItemId: String) = heldBack() ?: RepositoryResult.Content(Unit)

    override suspend fun restoreSubpages(pageItemIds: List<String>) = heldBack() ?: RepositoryResult.Content(Unit)

    override suspend fun rename(pageItemId: String, title: String, over: String?) =
        heldBack() ?: RepositoryResult.Content(Unit)
}
