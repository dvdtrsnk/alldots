package cz.alldots.app.data

import cz.alldots.app.domain.MovedItem
import cz.alldots.app.domain.SyncChanges
import cz.alldots.app.domain.SyncTopic
import cz.alldots.app.domain.Tenant
import cz.alldots.app.domain.note.PageChanges
import io.ktor.client.plugins.websocket.DefaultClientWebSocketSession
import io.ktor.websocket.Frame
import io.ktor.websocket.readText
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.job
import kotlinx.coroutines.launch
import kotlin.random.Random

private const val SYNC_PATH = "/api/sync"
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
 * After each connect and after a `spaces` frame the items the device keeps of a space, or keeps a name of, are asked
 * about behind the screens ([ItemSweep]), so that one that left its space without being named leaves the device too.
 *
 * After a drop it reconnects with [nextReconnectDelayMillis]. Each successful connect raises every topic once,
 * because the server does not replay what it published while the socket was away. A socket whose session the
 * server refused, by closing it as revoked or by refusing the handshake with `401`, does not reconnect
 * ([AuthenticatedApi.openSocket] refuses that session), and nor does one started while nobody is signed in. [start] and [stop] are called on one thread, the main thread of the app.
 *
 * With [offline], every connect and every text frame tells the offline layer that what it keeps may have changed and
 * that the server is reached, before the frame raises anything: a frame makes stale only what its change can affect
 * ([keptChange]), and a connect what changed since the cursor of the last connect of the same account, which the one
 * request of a connect answers ([SyncPositions.changeOf]) and, for a tenant it could not read or without a readable
 * answer, `GET /api/sync/changes` ([SyncPositions.catchUp]); everything when that cannot be told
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

    /** The name of the project of a space of [goneSpaces] ([AuthenticatedApi.goneProjectName]). */
    fun goneProjectName(space: String): String? = api.goneProjectName(space)

    /** Each item of a space that the server says is gone ([AuthenticatedApi.goneItems]). */
    val goneItems: Flow<SpaceItem> get() = api.goneItems

    private val sweep = ItemSweep(api, offline, appModulesReadTimeoutMillis)

    /** The app keeps a name of exactly [items]: after a connect, those the catch-up asks about are read. */
    fun keepsNamesOf(items: Set<SpaceItem>) = sweep.name(items)

    private val tenants = SyncTenants(api, changes, offline, appModulesReadTimeoutMillis, sweep)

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

    /** Stops the socket and waits for its work to finish. */
    suspend fun stopAndJoin() {
        val running = job
        job = null
        running?.cancelAndJoin()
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
        // The app modules come first, as for a frame: [OfflineLayer.connected] ends an offline state and tells the
        // windows to read again, and what they then read must not be an answer that a switch made while the socket was
        // away closed.
        api.loadedAppModules.refresh(appModulesReadTimeoutMillis)
        val newSchemas = tenants.connected()
        val schemas = launch { tenants.readSchemas(newSchemas) }
        val asking = launch { sweep.read() }
        val forgetting = launch { api.spaces.lost.collect(tenants::forget) }
        val frames = Frames(this)
        try {
            for (frame in session.incoming) {
                if (frame is Frame.Text) frames.handle(frame.readText())
            }
        } finally {
            frames.close()
            forgetting.cancel()
            schemas.cancel()
            asking.cancel()
        }
    }

    /** What the frames of one connection do, with the reads they leave running in [connection]. */
    private inner class Frames(private val connection: CoroutineScope) {
        private val raised = Channel<Pair<String?, Set<SyncTopic>>>(Channel.UNLIMITED)
        private var following: Job? = null
        private var loading: Job

        /** The sweeps the frames start, which end with the connection: its reconnect does not wait for them. */
        private val sweeps = Job(connection.coroutineContext.job)

        init {
            connection.launch { coalesce(raised) }
            loading = connection.launch { loadAppModules() }
        }

        suspend fun handle(text: String) {
            val (space, parsed) = parseSpaceFrame(text)
            if (parsed == SyncFrame.SpacesChanged) {
                following?.cancel()
                // The list is settled before a screen reads, so what came back or is lost is applied first.
                if (tenants.followSpaces()) {
                    connection.launch(sweeps) { sweep.read() }
                } else {
                    following = connection.launch { followSpacesAgain() }
                }
                return
            }
            if (parsed is SyncFrame.DocMoved) api.moved(parsed.itemId, space, parsed.movedTo)
            // First of all: frameArrived tells the windows when it ends an offline state, and what they then read
            // must not be an answer that this frame closed. The list is read after the switch, so that the device
            // keeps a list that was read after the frame (the echo of this window's own switch comes this way too).
            if (parsed is SyncFrame.AppModulesChanged && space == null) switched()
            if (space != null) parsed?.mailGone()?.let { gone -> dropMail(space, gone) }
            // After the mail and the records, which the kept answers tell, and before the windows are told to read.
            tellDeleted(space, parsed)
            offline?.frameArrived(parsed.keptChange(space))
            if (parsed is SyncFrame.PageChanged) pages.changed(parsed.itemId)
            if (parsed is SyncFrame.DocMoved) pages.changed(parsed.itemId)
            val topics = parsed?.topics(tenants.keysOf(space), space).orEmpty()
            if (topics.isNotEmpty()) {
                raised.trySend(space to topics)
                if (parsed is SyncFrame.DocMoved) raised.trySend(parsed.movedTo.space to topics)
            }
        }

        private suspend fun tellDeleted(space: String?, frame: SyncFrame?) {
            val deleted = (frame as? SyncFrame.DatabaseChanged)?.takeIf { it.deleted }?.itemId
            if (space != null && deleted != null) api.itemGone(space, deleted)
        }

        private suspend fun dropMail(space: String, gone: MailGone) {
            val account = api.session()?.let(::accountKey) ?: return
            offline?.dropMail(account, space, gone)
        }

        private suspend fun switched() {
            api.loadedAppModules.switchedByFrame(appModulesReadTimeoutMillis)
            // A read that failed leaves the list the screens follow as it was, so it is read again, the backoff
            // starting anew: the loop that may still be waiting is replaced by one that has just begun.
            if (api.loadedAppModules.needsRead()) {
                loading.cancel()
                loading = connection.launch { loadAppModules() }
            }
        }

        fun close() {
            raised.close()
            loading.cancel()
            following?.cancel()
            sweeps.cancel()
        }
    }

    /** [SyncTenants.followSpaces] until it succeeds, waiting as a reconnect does, while somebody is signed in. */
    private suspend fun followSpacesAgain() {
        var attempt = 0
        while (api.session() != null) {
            delay(reconnectDelay(attempt))
            attempt += 1
            if (tenants.followSpaces()) {
                sweep.read()
                return
            }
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
}

private fun String?.tenant(): Tenant = if (this == null) Tenant.Personal else Tenant.Space(this)
