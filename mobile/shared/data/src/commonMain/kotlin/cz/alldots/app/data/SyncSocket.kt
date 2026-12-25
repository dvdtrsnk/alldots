package cz.alldots.app.data

import cz.alldots.app.domain.MovedItem
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SyncChanges
import cz.alldots.app.domain.SyncTopic
import cz.alldots.app.domain.Tenant
import cz.alldots.app.domain.note.PageChanges
import io.ktor.client.plugins.websocket.DefaultClientWebSocketSession
import io.ktor.http.HttpMethod
import io.ktor.websocket.Frame
import io.ktor.websocket.readText
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable
import kotlin.random.Random

private const val SYNC_PATH = "/api/sync"
private const val CHANGES_PATH = "/api/sync/changes"
private val CURSOR = Regex("[0-9]{1,18}")
private const val RECONNECT_BASE_DELAY_MILLIS = 1_000L
private const val RECONNECT_MAX_DELAY_MILLIS = 30_000L
// The first attempt whose ceiling, 1 s doubled per attempt, passes the 30 s cap.
private const val RECONNECT_CAPPED_ATTEMPT = 5
// Frames that arrive within this time of each other raise their topics once.
private const val FRAME_COALESCE_MILLIS = 300L

/**
 * The reconnect delay of `WS /api/sync` before attempt [attempt] (0 after the first drop): its ceiling doubles from
 * 1 s per attempt up to 30 s, and the delay is jittered between the 1 s floor and that ceiling, so clients dropped by
 * the same fault do not come back at once. The web client waits the same.
 */
internal fun nextReconnectDelayMillis(attempt: Int, random: () -> Double): Long {
    val ceiling = if (attempt >= RECONNECT_CAPPED_ATTEMPT) {
        RECONNECT_MAX_DELAY_MILLIS
    } else {
        minOf(RECONNECT_MAX_DELAY_MILLIS, RECONNECT_BASE_DELAY_MILLIS shl attempt)
    }
    return RECONNECT_BASE_DELAY_MILLIS + (random() * (ceiling - RECONNECT_BASE_DELAY_MILLIS)).toLong()
}

/**
 * The one authenticated `WS /api/sync` connection of a window. The server sends thin frames that name what changed;
 * this socket turns those that concern a [SyncTopic] into a raise of [changes], and the screens read the data again
 * over REST. It goes out with the session of [api], as every request of the window does.
 *
 * A connect reads every tenant with one request (`GET /api/sync/connect`, [SyncConnect]): the list of the spaces, what
 * each tenant changed since its cursor and the database keys of its schema. The full schema of a tenant whose schema
 * version is new to this socket is read in the background after the topics are raised. A server that does not answer
 * it is asked the list, the changes and the schema of each tenant one after the other. A `spaces` frame reads the list
 * of the spaces again before the offline layer and the screens are told, a `doc:moved` frame records the move of the
 * item ([AuthenticatedApi.movedItems]).
 *
 * After a drop it reconnects with [nextReconnectDelayMillis]. Each successful connect raises every topic once,
 * because the server does not replay what it published while the socket was away. A socket whose session the
 * server refused, by closing it as revoked or by refusing the handshake with `401`, does not reconnect
 * ([AuthenticatedApi.openSocket] signs the window out), and nor does one started while nobody is signed in. [start] and [stop] are called on one thread, the main thread of the app.
 *
 * With [offline], every connect and every text frame tells the offline layer that what it keeps may have changed and
 * that the server is reached, before the frame raises anything: a frame makes stale only what its change can affect
 * ([keptChange]), and a connect what changed since the cursor of the last connect of the same account, which it reads
 * from `GET /api/sync/changes` ([catchUp]); everything when that cannot be told
 * (docs/adr/2026-12-16-mobile-a-change-makes-stale-only-the-kept-answers-it-can-affect.md). A frame that a page
 * changed raises its item on [pages], so an open note reads it again
 * (docs/adr/2026-11-23-note-edits-merge-three-ways-and-wait-on-the-device.md). A frame that an app module was
 * switched drops what the window kept of the databases it closes or reopens ([AuthenticatedApi.appModulesSwitched]:
 * every answer the offline layer kept, and the schema the collection reads hold) and reads the list after it
 * ([LoadedAppModules.switchedByFrame], for at most [appModulesReadTimeoutMillis], so that the list the device keeps
 * is one read after the frame), before it tells the offline layer and before it raises every topic, so the screens
 * that read again go to the server. The server does not replay
 * frames, so each connect, which is also how a window coming to the foreground ([start] after [stop]) reconnects,
 * reads the app modules from the server before it tells the offline layer ([LoadedAppModules.refresh], for at most
 * [appModulesReadTimeoutMillis]): a list that differs from the one the windows of the process loaded is applied as a
 * frame is, without one. A connect that cannot read the list applies nothing. The first list a process loads, at the
 * first connect that reads it, is compared with the list the device kept from the launches before, and applies a
 * switch when an app module that list has on is off in it; a device that kept no list only loads it
 * ([LoadedAppModules.refresh]). Until a list is loaded the offline layer holds back what the device kept of the
 * databases of the app modules ([UnloadedAppModules]), so a connect that could not read it reads it again, with the
 * backoff of a reconnect, for as long as the socket stays up, and tells the windows when it was loaded. A connect or a
 * frame whose read of the list failed is read again the same way, although a list is loaded: the screens that hide
 * the entry points of an app module follow the loaded list ([AuthenticatedApi.enabledAppModules]), which stays what
 * it was until a read succeeds.
 */
class SyncSocket internal constructor(
    private val api: AuthenticatedApi,
    private val changes: SyncChanges,
    private val scope: CoroutineScope,
    private val reconnectDelay: (attempt: Int) -> Long,
    private val coalesceMillis: Long,
    private val offline: OfflineLayer? = null,
    private val pages: PageChanges = PageChanges(),
    private val appModulesReadTimeoutMillis: Long = APP_MODULES_READ_TIMEOUT_MILLIS,
) {
    constructor(
        api: AuthenticatedApi,
        changes: SyncChanges,
        scope: CoroutineScope,
        offline: OfflineLayer? = null,
        pages: PageChanges = PageChanges(),
    ) : this(
        api,
        changes,
        scope,
        { attempt -> nextReconnectDelayMillis(attempt, Random::nextDouble) },
        FRAME_COALESCE_MILLIS,
        offline,
        pages,
    )

    private var job: Job? = null

    /** Each item the device learns to be in another tenant ([AuthenticatedApi.movedItems]). */
    val movedItems: Flow<MovedItem> get() = api.movedItems

    /** The id of each space the person lost, not one whose project came back to them. */
    val goneSpaces: Flow<String> get() = api.goneSpaces

    /** The account key the cursors belong to. */
    private var cursorsOf: String? = null

    /** The cursor of the last catch-up that was answered, by the space it is of (`null` for the personal tenant). */
    private val cursors = HashMap<String?, String>()

    /** The version of the schema of each tenant whose full schema was read for it, by the space it is of. */
    private val schemaVersions = HashMap<String?, String>()

    /** The canonical key of every database by its id, by the space they are of; `null` when a schema cannot be read. */
    private val databaseKeys = HashMap<String?, Map<String, String>?>()

    /** Connects, and stays connected until [stop]; does nothing while it already runs. */
    fun start() {
        if (job?.isActive == true) return
        job = scope.launch { run() }
    }

    /** Closes the socket with a normal close frame; no reconnect follows until the next [start]. */
    fun stop() {
        job?.cancel()
        job = null
    }

    private suspend fun run() {
        var attempt = 0
        while (true) {
            api.openSocket(SYNC_PATH) { session ->
                attempt = 0
                listen(session)
            } ?: return
            delay(reconnectDelay(attempt))
            attempt += 1
        }
    }

    private suspend fun listen(session: DefaultClientWebSocketSession) = coroutineScope {
        val newSchemas = connected()
        val schemas = launch { readSchemas(newSchemas) }
        val raised = Channel<Pair<String?, Set<SyncTopic>>>(Channel.UNLIMITED)
        launch { coalesce(raised) }
        var following: Job? = null
        val forgetting = launch { api.spaces.lost.collect { space -> cursors.remove(space) } }
        var loading = launch { loadAppModules() }
        try {
            for (frame in session.incoming) {
                if (frame !is Frame.Text) continue
                val (space, parsed) = parseSpaceFrame(frame.readText())
                if (parsed == SyncFrame.SpacesChanged) {
                    following?.cancel()
                    // The list is settled before a screen reads, so what came back or is lost is applied first.
                    if (!followSpaces()) following = launch { followSpacesAgain() }
                    continue
                }
                if (parsed is SyncFrame.DocMoved) api.moved(parsed.itemId, space, parsed.movedTo)
                // First of all: frameArrived tells the windows when it ends an offline state, and what they then read
                // must not be an answer that this frame closed. The list is read after the switch, so that the device
                // keeps a list that was read after the frame (the echo of this window's own switch comes this way too).
                if (parsed is SyncFrame.AppModulesChanged && space == null) {
                    api.loadedAppModules.switchedByFrame(appModulesReadTimeoutMillis)
                    // A read that failed leaves the list the screens follow as it was, so it is read again, the backoff
                    // starting anew: the loop that may still be waiting is replaced by one that has just begun.
                    if (api.loadedAppModules.needsRead()) {
                        loading.cancel()
                        loading = launch { loadAppModules() }
                    }
                }
                offline?.frameArrived(parsed.keptChange(space))
                if (parsed is SyncFrame.PageChanged) pages.changed(parsed.itemId)
                if (parsed is SyncFrame.DocMoved) pages.changed(parsed.itemId)
                val topics = parsed?.topics(keysOf(space)).orEmpty()
                if (topics.isNotEmpty()) {
                    raised.trySend(space to topics)
                    if (parsed is SyncFrame.DocMoved) raised.trySend(parsed.movedTo.space to topics)
                }
            }
        } finally {
            raised.close()
            loading.cancel()
            forgetting.cancel()
            following?.cancel()
            schemas.cancel()
        }
    }

    /**
     * What a connect does before the first frame: the app modules the window loaded are compared first, as for a
     * frame, because [OfflineLayer.connected] ends an offline state and tells the windows to read again, and what they
     * then read must not be an answer that a switch made while the socket was away closed. Then every tenant is read
     * and every topic of each is raised. Returns the tenants whose schema version is new, with it.
     */
    private suspend fun connected(): List<Pair<String?, String>> {
        api.loadedAppModules.refresh(appModulesReadTimeoutMillis)
        return connectedInOneRequest() ?: connectedTenantByTenant()
    }

    /**
     * [connected] with the one request of [SyncConnect], whose list of spaces is applied as one read from
     * `GET /api/spaces` is. `null`, having applied nothing, when there is no readable answer.
     */
    private suspend fun connectedInOneRequest(): List<Pair<String?, String>>? {
        keepsCursors()
        var answer: ConnectAnswer? = null
        val listed = api.spaces.refreshBy {
            SyncConnect(api).read(cursors.toMap(), appModulesReadTimeoutMillis).also { answer = it }?.spaces
        }
        val tenants = answer?.tenants?.takeIf { listed != null }?.sortedBy { it.space.orEmpty() } ?: return null
        val spaces = tenants.mapNotNull { it.space }
        cursors.keys.retainAll(spaces.toSet() + null)
        schemaVersions.keys.retainAll(spaces.toSet() + null)
        val changed = tenants.map { it.space to changeOf(it) }.toMap()
        offline?.connected(changed.getValue(null), spaces.map { changed.getValue(it) })
        databaseKeys.clear()
        tenants.forEach { databaseKeys[it.space] = it.caughtUp?.databaseKeys ?: readDatabaseKeys(it.space) }
        raiseEveryTopic(spaces)
        if (offline == null) return emptyList()
        return tenants.mapNotNull { tenant ->
            val version = tenant.caughtUp?.schemaVersion
            if (version == null || schemaVersions[tenant.space] == version) null else tenant.space to version
        }
    }

    /** What [tenant] may have made stale, whose cursor is kept; a tenant with an error is caught up on its own. */
    private suspend fun changeOf(tenant: ConnectTenant): KeptChange {
        val caughtUp = tenant.caughtUp ?: return catchUp(tenant.space)
        if (!keepsCursors()) return KeptChange.Everything.inSpace(tenant.space)
        val since = cursors.put(tenant.space, caughtUp.cursor)
        return if (since == null || caughtUp.reset) {
            KeptChange.Everything.inSpace(tenant.space)
        } else {
            keptChangeOf(caughtUp.changes, tenant.space)
        }
    }

    /** [connected] against a server without the one request: the list is read, then each tenant is caught up. */
    private suspend fun connectedTenantByTenant(): List<Pair<String?, String>> {
        val spaces = (api.spaces.refresh(requestTimeoutMillis = appModulesReadTimeoutMillis) ?: api.spaces.active)
            .orEmpty().sorted()
        cursors.keys.retainAll(spaces.toSet() + null)
        offline?.connected(catchUp(null), spaces.map { catchUp(it) })
        databaseKeys.clear()
        (listOf(null) + spaces).forEach { space -> databaseKeys[space] = readDatabaseKeys(space) }
        raiseEveryTopic(spaces)
        return emptyList()
    }

    private fun raiseEveryTopic(spaces: List<String>) {
        changes.raise(SyncTopic.entries.toSet())
        spaces.forEach { changes.raise(SyncTopic.entries.toSet(), Tenant.Space(it)) }
    }

    /**
     * Reads the schema of each tenant of [due], one after the other, so that the offline layer keeps it. A read that
     * fails leaves the version new, so the next connect reads it again.
     */
    private suspend fun readSchemas(due: List<Pair<String?, String>>) {
        for ((space, version) in due) {
            val answer = (space?.let(api::inSpace) ?: api).send(HttpMethod.Get, "/api/schema")
            if (answer is ApiResponse.Success) schemaVersions[space] = version
        }
    }

    /**
     * What a `spaces` frame does: the list of the spaces is read, then the offline layer is told that anything may
     * have changed, and every topic of the personal tenant and of each listed space is raised. `false`, having done
     * none of it, when the list cannot be read.
     */
    private suspend fun followSpaces(): Boolean {
        val spaces = api.spaces.refresh(requestTimeoutMillis = appModulesReadTimeoutMillis) ?: return false
        offline?.connected(KeptChange.Everything)
        raiseEveryTopic(spaces.sorted())
        return true
    }

    /** [followSpaces] until it succeeds, waiting as a reconnect does, while somebody is signed in. */
    private suspend fun followSpacesAgain() {
        var attempt = 0
        while (api.session() != null) {
            delay(reconnectDelay(attempt))
            attempt += 1
            if (followSpaces()) return
        }
    }

    /** Raises what [raised] collects, after [coalesceMillis], once for each tenant. */
    private suspend fun coalesce(raised: Channel<Pair<String?, Set<SyncTopic>>>) {
        for (first in raised) {
            delay(coalesceMillis)
            val topics = hashMapOf(first.first to first.second.toMutableSet())
            while (true) {
                val (space, more) = raised.tryReceive().getOrNull() ?: break
                topics.getOrPut(space) { mutableSetOf() } += more
            }
            topics.forEach { (space, raise) -> changes.raise(raise, space.tenant()) }
        }
    }

    /**
     * Reads the list of the app modules again while the window needs it ([LoadedAppModules.needsRead]): none of the
     * account is loaded, which is when the first read of the connect failed or stalled, or the last read failed, after
     * the connect or after a frame, and the screens follow a list that may be older than the server's. The offline
     * layer answers nothing of the databases of an app module until a list is loaded, and the sync socket is the only
     * one that reads it, on a connect and for a frame. It waits as a reconnect does ([reconnectDelay]), and stops when
     * a read succeeded, by it or by anything else, when nobody is signed in, and with the socket. The list it read may
     * have applied a switch, and in any case opens what the offline layer held back, so the windows are told as for a
     * frame, and every topic is raised.
     */
    private suspend fun loadAppModules() {
        var attempt = 0
        while (api.session() != null && api.loadedAppModules.needsRead()) {
            delay(reconnectDelay(attempt))
            attempt += 1
            api.loadedAppModules.refresh(appModulesReadTimeoutMillis)
            if (!api.loadedAppModules.needsRead()) {
                offline?.frameArrived()
                changes.raise(SyncTopic.entries.toSet())
            }
        }
    }

    /**
     * What the server changed while the socket was away, read from `GET /api/sync/changes` since the cursor of the last
     * catch-up of the account signed in, for at most [appModulesReadTimeoutMillis]; the cursor it answers is kept for
     * the next connect. [KeptChange.Everything] without an offline layer, on the first connect of an account, when the
     * server answers `reset` and when the read fails, which keeps the cursor as it was. The read starts once the socket
     * is open, so a change the socket was not there for is either answered or arrives as a frame.
     */
    private suspend fun catchUp(space: String?): KeptChange {
        if (!keepsCursors()) return KeptChange.Everything.inSpace(space)
        val since = cursors[space]
        val path = if (since == null) CHANGES_PATH else "$CHANGES_PATH?since=$since"
        val tenant = space?.let(api::inSpace) ?: api
        val read = tenant.readFromServer(path, appModulesReadTimeoutMillis).decode<SyncChangesAnswer>()
        val answer = (read as? RepositoryResult.Content)?.value?.takeIf { CURSOR.matches(it.cursor) }
        answer?.let { cursors[space] = it.cursor }
        return when {
            answer == null || since == null || answer.reset -> KeptChange.Everything.inSpace(space)
            else -> keptChangeOf(answer.changes, space)
        }
    }

    /**
     * Whether cursors are kept: with an offline layer and somebody signed in. Those of another account than the one
     * signed in are dropped first, with what else this socket keeps of it, so that they are never sent.
     */
    private fun keepsCursors(): Boolean {
        val account = api.session()?.let(::accountKey)
        if (offline == null || account == null) return false
        if (cursorsOf != account) {
            cursorsOf = account
            cursors.clear()
            schemaVersions.clear()
        }
        return true
    }

    /** The canonical keys of the databases of the tenant of [space]; a space met only now by one of its frames. */
    private suspend fun keysOf(space: String?): Map<String, String>? =
        if (space in databaseKeys) databaseKeys[space] else readDatabaseKeys(space).also { databaseKeys[space] = it }

    /** The canonical key of every database of the tenant by its id, or `null` when the schema cannot be read. */
    private suspend fun readDatabaseKeys(space: String?): Map<String, String>? =
        when (val schema = (space?.let(api::inSpace) ?: api).send(HttpMethod.Get, "/api/schema").decode<SyncSchema>()) {
            is RepositoryResult.Failure -> null
            is RepositoryResult.Content ->
                schema.value.databases
                    .mapNotNull { database -> database.key?.let { database.databaseId to it } }
                    .toMap()
        }
}

@Serializable
private data class SyncSchema(val databases: List<SyncSchemaDatabase>)

@Serializable
private data class SyncSchemaDatabase(val databaseId: String, val key: String? = null)

private fun String?.tenant(): Tenant = if (this == null) Tenant.Personal else Tenant.Space(this)
