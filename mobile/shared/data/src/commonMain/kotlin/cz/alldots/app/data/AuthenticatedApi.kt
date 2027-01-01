package cz.alldots.app.data

import cz.alldots.app.core.AppModuleKey
import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.PlaybackSource
import cz.alldots.app.core.SessionStorage
import cz.alldots.app.core.StoredSession
import cz.alldots.app.domain.FollowsMovedItemsKey
import cz.alldots.app.domain.ItemChanges
import cz.alldots.app.domain.MovedItem
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SpaceAccess
import cz.alldots.app.domain.Tenant
import cz.alldots.app.domain.WrittenForKey
import io.ktor.client.plugins.websocket.DefaultClientWebSocketSession
import io.ktor.http.ContentType
import io.ktor.http.HttpMethod
import io.ktor.http.encodeURLPathPart
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlin.concurrent.atomics.AtomicLong
import kotlin.concurrent.atomics.ExperimentalAtomicApi

/**
 * The calls of a signed-in person: every request goes to the stored server with the stored token. A `401` means
 * the server no longer knows the session the request went out with, so [onSessionRejected] runs once with that session
 * before the failure is returned. Another one may be stored by then; what the refusal ends is decided there.
 *
 * In a coroutine that works for an account ([cz.alldots.app.domain.WrittenFor]) a request goes out only with the
 * session of that account. Once another one is signed in nothing is sent, queued or kept, [onSessionRejected] does not
 * run, and the call fails as [FailureKind.UNAUTHORIZED] without a status ([isHeldBack]).
 *
 * Every successful write is announced on [changes], so that the open screens of the window load again
 * (docs/adr/2026-11-16-open-mobile-screens-reload-after-any-write-of-their-window.md): a request other than a `GET`,
 * except those that only read or only save the text of a page, which [announces] lists, and those their caller sends as
 * reads ([send]).
 *
 * With [offline], a read of the offline set ([OfflineRoutes]) is answered by that layer, from what the device keeps
 * or from the server
 * (docs/adr/2026-12-16-mobile-a-change-makes-stale-only-the-kept-answers-it-can-affect.md), and a write of a queued
 * route ([QueuedRoute]) is sent or queued by it (docs/adr/2026-11-23-mobile-writes-wait-in-an-ordered-queue-without-a-
 * connection.md); the window's [AuthenticatedApi] sends what the layer replays, and the Inbox captures its outbox keeps
 * ([CaptureOutbox]). Every other request still goes to the server, and the layer learns from its outcome whether the
 * server was reached and whether a write may have changed what it keeps; a `GET` among them first waits until the
 * queued writes reached the server ([OfflineWrites.drained]), so it shows them.
 *
 * An item moves between the personal tenant and a space when its project is shared or the sharing ends. A write
 * follows it, and the answer names the tenant that took it ([MOVED_HEADER]); a read is answered `410 item_moved`. Both
 * are recorded ([moved]) and told on [movedItems].
 *
 * A window's api ([takesOverSender] `true`) attaches its sender to [offline] and replaces the one attached before; an
 * entry without a window (`false`, `InboxCaptureSDK`) attaches its sender only when none is attached yet
 * (docs/adr/2026-11-27-apple-system-entry-points-run-in-the-app-over-a-headless-sdk.md).
 *
 * An app module switched on or off closes or reopens databases for every read, so what the device keeps of them is
 * dropped ([appModulesSwitched]) when its own `PATCH /api/app-modules` succeeded, before the open screens are told to
 * read again, when the sync socket receives the frame of a switch made anywhere, when the list the socket reads on
 * a connect differs from the one the windows of the process loaded, and when the first list a process loads has an
 * app module off that the list the device kept had on ([loadedAppModules]). What is kept is shared by every window of
 * the process, and so are the count of the switches that [HttpCollectionReads] reads its schema again by and the list
 * that count is compared with.
 *
 * [inSpace] gives the api of one shared space: it shares everything with this one but its [changes], and sends each
 * request to the space form `/api/spaces/<id>` + the path, keeps and queues it under that space, and does not send a
 * request of a route the space does not serve ([SpaceRoutes]). Every routing decision is still made on the inner
 * `/api/...` path. A request of a space that the server answers `404` reads the spaces list again
 * ([SpaceMembership.refresh]), as the sync socket does on every connect.
 */
@OptIn(ExperimentalAtomicApi::class)
@Suppress("TooManyFunctions") // Every request kind of the window goes through this one class.
class AuthenticatedApi(
    private val client: ApiClient,
    private val storage: SessionStorage,
    val changes: ItemChanges = ItemChanges(),
    internal val offline: OfflineLayer? = null,
    takesOverSender: Boolean = true,
    private val onSessionRejected: suspend (StoredSession) -> Unit,
) {
    /** The api this one was made from by [inSpace], whose app modules, switches and spaces list it shares. */
    private var root: AuthenticatedApi? = null

    /** The api of the person's own tenant, which this one was made from when it is a space's. */
    internal val personal: AuthenticatedApi get() = root ?: this

    /** The space every request of this api is for, or `null` for the personal tenant. */
    internal var spaceId: String? = null
        private set

    /**
     * The api of the space [spaceId], which shares the session, the client, the offline layer and the app modules of
     * this one; [changes] is the bus its screens reload on.
     */
    fun inSpace(spaceId: String, changes: ItemChanges = ItemChanges()): AuthenticatedApi =
        AuthenticatedApi(root ?: this, spaceId, changes)

    private constructor(parent: AuthenticatedApi, spaceId: String, changes: ItemChanges) : this(
        parent.client,
        parent.storage,
        changes,
        parent.offline,
        takesOverSender = false,
        parent.onSessionRejected,
    ) {
        root = parent
        this.spaceId = spaceId
    }

    /** The tenant every request of this api is for. */
    internal val tenant: Tenant get() = spaceId?.let { Tenant.Space(it) } ?: Tenant.Personal

    /** What the member may do in the space [spaceId]: the one object of the space until the device loses it. */
    fun spaceAccess(spaceId: String): SpaceAccess = spaces.accessOf(spaceId)

    /** How many times the device lost the space [spaceId]: a part that keeps something of it in memory ends with it. */
    fun spaceEpoch(spaceId: String): Int = spaces.epochOf(spaceId)

    /**
     * Sends what the offline layer keeps (the queued writes, the note pages and the Inbox captures), each request with
     * the session of the account it waits for, and not at all once that account is not signed in any more; a `401`
     * refuses that session, as for [send].
     */
    private val queueSender = object : QueueSender {
        override fun account(): String? = this@AuthenticatedApi.account()

        override fun session(): StoredSession? = storage.load()

        override suspend fun send(account: String, request: ApiRequest): ApiResponse =
            sent(account) { transmit(it, request) }

        override suspend fun upload(account: String, path: String, body: RawBody): ApiResponse =
            sent(account) { client.upload(it.serverUrl, path, it.token, body, emptyList()) }

        private suspend fun sent(account: String, request: suspend (StoredSession) -> ApiResponse): ApiResponse {
            val session = storage.load()?.takeIf { accountKey(it) == account } ?: return refusalOf(null)
            val response = request(session)
            if (response is ApiResponse.Failure && response.status == UNAUTHORIZED_STATUS) onSessionRejected(session)
            return response
        }
    }

    init {
        if (takesOverSender) offline?.writes?.attach(queueSender) else offline?.writes?.attachIfNone(queueSender)
    }

    /** The switches counted without an [offline] layer, which has no store the windows share. */
    private val ownSwitches = AtomicLong(0)
    private val switches: AtomicLong get() = root?.ownSwitches ?: ownSwitches

    /**
     * How many app module switches the device knows of ([appModulesSwitched]). A part that keeps what the databases of
     * an app module held in memory, the schema, stamps its copy with this number before its request goes out and
     * reads again once the number moved. The count is kept where the answers are removed: with an [offline] layer, in
     * its store, which every window of the process shares, so a switch that another window made or learned of, while
     * this window's socket was stopped, moves it here too. Without a layer nothing is shared, and the window counts
     * the switches it learned of itself.
     */
    internal suspend fun appModuleSwitches(): Long = offline?.store?.answersClearedNow() ?: switches.load()

    /**
     * The app modules the windows of the process last learned, which the sync socket reads again on every connect and
     * the offline layer waits for before it answers from what the device kept of the databases an app module owns.
     */
    internal val loadedAppModules: LoadedAppModules get() = root?.loadedAppModules ?: ownLoadedAppModules
    private val ownLoadedAppModules = LoadedAppModules(this)

    /** The spaces the person is a member of, which the sync socket reads on every connect and a space's `404` reads. */
    internal val spaces: SpaceMembership get() = root?.spaces ?: ownSpaces
    private val ownSpaces = SpaceMembership(this)

    /**
     * The id of each space that ended, after the device deleted what it kept of a lost one or moved what it kept of one
     * whose project came back; found by the list read on every connect of the sync socket and after a request of a
     * space that the server answered `404`.
     */
    val lostSpaces: Flow<String> get() = spaces.lost

    /** The id of each space of [lostSpaces] that the person lost, as opposed to one whose project came back to them. */
    val goneSpaces: Flow<String> get() = spaces.gone

    /**
     * Each item of a space that the server says is gone: deleted by a frame, or a read of the item answered `404` in a
     * space the person is still a member of. An item that is known to have moved is not told.
     */
    internal val goneItems: Flow<SpaceItem> get() = spaces.goneItems.asSharedFlow()

    /**
     * The server says that the item [itemId] of [space] is gone: it is removed from the device
     * ([OfflineLayer.removeItem]) and the screens are told. An item known to have moved is not told, and is removed
     * only for [refused], a `404` of its read in [space]: a frame of the tenant it left says nothing of its copies. Such
     * a `404` of an item whose move is not settled settles it, as the copies taken along are still to be judged.
     */
    internal suspend fun itemGone(space: String, itemId: String, refused: Boolean = false) {
        val here = moves.tenantOf(itemId, space) == space
        if (!here && !refused) return
        // Whoever asked may be gone by now; the screens still have to be told what the device removes.
        withContext(NonCancellable) {
            val account = storage.load()?.let(::accountKey)
            val item = SpaceItem(space, itemId)
            val layer = offline
            if (account != null && layer != null) {
                layer.removeItem(account, itemId, space)
                if (item in moves.unsettled) {
                    val to = moves.tenantOf(itemId, space)
                    layer.launch { personal.settleMove(account, item, to) }
                }
            }
            if (here) spaces.goneItems.tryEmit(item)
        }
    }

    /** The name of the project of a space of [goneSpaces]; the device has forgotten everything else of it. */
    fun goneProjectName(space: String): String? = spaces.goneProjectName(space)

    /** Where the items that moved are now; the store's, which the windows share, or without a layer the root's own. */
    internal val moves: KeptMoves get() = offline?.store?.moves ?: personal.ownMoves
    private val ownMoves = KeptMoves()

    /**
     * Each item the device learns to be in another tenant, and again each time a read that went out after that is told
     * so. A read that goes after the item itself, as those of a page's text and of a note's editor do, tells no known
     * move again; an editor opened later at the address the item left tells it once ([MovedItemReads]).
     */
    val movedItems: Flow<MovedItem> get() = moves.items

    /**
     * The item [itemId] of the tenant [from] is in [to]. News of it moves what the device keeps of the item and, for a
     * space the device does not know yet, reads the list of the spaces again behind the request that told it: the list
     * is read through this api, so a request cannot wait for it. With [told], a move known before is told once more.
     * An item that left a space is settled behind the request too ([settleMove]), when the move is news or something
     * of it is still to be removed there.
     */
    internal suspend fun moved(itemId: String, from: String?, to: MovedTo, told: Boolean = false): Unit =
        // A move is news once, so a caller that goes away between recording and applying it would leave it unapplied.
        withContext(NonCancellable) {
            val news = moves.moved(itemId, from, to.space)
            to.space?.let { moves.cameBack(SpaceItem(it, itemId)) }
            if (!news && told && from != to.space) moves.told(itemId, from, to.space)
            val layer = offline
            val account = storage.load()?.let(::accountKey)
            if (layer != null && account != null) {
                // Asked before the move is applied, which takes the page along.
                val left = from?.takeIf { it != to.space }?.takeIf {
                    news || SpaceItem(it, itemId) in moves.unsettled || layer.store.keeps(account, itemId, it)
                }
                if (news) {
                    layer.itemMoved(account, itemId, from, to.space)
                    val space = to.space
                    if (space != null && spaces.active?.contains(space) != true) layer.launch { spaces.refresh() }
                }
                if (left != null) layer.launch { personal.settleMove(account, SpaceItem(left, itemId), to.space) }
            }
        }

    /**
     * Reads the item of [item], which moved to the tenant [to], once there, so that the device keeps it in that tenant,
     * and then removes it from the space it left. A `404` there means the person cannot read it there either: it is
     * removed from both. Any other answer leaves the old copies, to be asked about again ([KeptMoves.unsettled]).
     */
    private suspend fun settleMove(account: String, item: SpaceItem, to: String?) {
        val layer = offline ?: return
        if (!moves.settling(item)) return
        var settled = false
        try {
            val there = to?.let { inSpace(it) } ?: this
            val answer = there.readKept("/api/items/${item.itemId.encodeURLPathPart()}")
            val unreadable = (answer as? ApiResponse.Failure)?.status == NOT_FOUND_STATUS
            if ((answer is ApiResponse.Success || unreadable) && storage.load()?.let(::accountKey) == account) {
                if (unreadable) layer.removeItem(account, item.itemId, to)
                // An item that came back meanwhile is in its space again.
                if (moves.tenantOf(item.itemId, item.space) != item.space) {
                    layer.removeItem(account, item.itemId, item.space)
                }
                settled = true
            }
        } finally {
            moves.settleEnded(item, settled)
        }
    }

    /**
     * Sends a read and keeps what the server answers as any read does, without answering from what is kept. A `401`
     * refuses the session it was sent with, as for [send].
     */
    internal suspend fun readKept(
        path: String,
        method: HttpMethod = HttpMethod.Get,
        query: List<Pair<String, String>> = emptyList(),
        body: String? = null,
        requestTimeoutMillis: Long? = null,
    ): ApiResponse {
        val stored = sessionOfCall()
        val session = stored.servedFor(spaceId, method, path) ?: return refusalOf(stored)
        val request = ApiRequest(
            method, path, query, body, requestTimeoutMillis = requestTimeoutMillis, space = spaceId,
        )
        val response = offline?.readKept(session, request) { transmit(session, it) } ?: transmit(session, request)
        if (response is ApiResponse.Failure && response.status == UNAUTHORIZED_STATUS) onSessionRejected(session)
        return response
    }

    /**
     * The app modules the signed-in account has switched off, as the windows of the process last learned the list,
     * each time that changes; empty until a list is learned ([LoadedAppModules.switchedOff]). A screen of an app module
     * closes when its module appears here.
     */
    val switchedOffAppModules: Flow<Set<AppModuleKey>> get() = loadedAppModules.switchedOff

    /**
     * The app modules the signed-in account has switched on, as the windows of the process last learned the list, each
     * time that changes; empty until a list is learned, so every app module counts as off until then
     * ([LoadedAppModules.enabled]). A screen that offers an app module's entry points shows them only while it is here.
     */
    val enabledAppModules: Flow<Set<AppModuleKey>> get() = loadedAppModules.enabled

    /**
     * Whether the window has learned the app modules of the signed-in account: until then the databases they own are
     * left out of what the offline layer answers ([LoadedAppModules.isLoaded]).
     */
    val appModulesLoaded: Flow<Boolean> get() = loadedAppModules.known

    /** The session signed in now, or `null` when nobody is. */
    fun session(): StoredSession? = storage.load()

    /**
     * Names the account signed in now, `null` when nobody is, as a [cz.alldots.app.domain.WrittenFor] names one.
     * Signing in again gives another name, also to the same person.
     */
    fun account(): String? = storage.load()?.let(::accountKey)

    /**
     * The session a call of this coroutine goes out with: the one signed in, and `null` when it is not of the account
     * the coroutine works for. A coroutine that works for nobody yet works for the account of this session from now on.
     */
    internal suspend fun sessionOfCall(): StoredSession? {
        val session = storage.load() ?: return null
        return session.takeIf { worksFor(accountKey(it)) }
    }

    /**
     * Drops what the device kept of the databases an app module closes or reopens: the answers and the pages the
     * offline layer keeps are removed and the switch is counted ([appModuleSwitches]) in one step
     * ([OfflineStore.clearAnswers]). A part that stamps its copy with the new number therefore read it after the
     * removal, from the server and not from a kept answer. Answers the new number.
     */
    internal suspend fun appModulesSwitched(): Long {
        val store = offline?.store ?: return switches.addAndFetch(1L)
        return store.clearAnswers()
    }

    /**
     * Reads [path] from the server whatever the offline layer keeps for it, and does not tell the layer what came
     * back: the caller does that once it has applied what the answer means for what is kept. [requestTimeoutMillis]
     * bounds the read ([ApiClient.send]); one that is not answered in time fails as any read with no answer. A `401`
     * refuses the session it was sent with, as for [send].
     */
    internal suspend fun readFromServer(path: String, requestTimeoutMillis: Long? = null): ApiResponse {
        val stored = sessionOfCall()
        val session = stored.servedFor(spaceId, HttpMethod.Get, path) ?: return refusalOf(stored)
        val request = ApiRequest(HttpMethod.Get, path, requestTimeoutMillis = requestTimeoutMillis, space = spaceId)
        val response = transmit(session, request)
        if (response is ApiResponse.Failure && response.status == UNAUTHORIZED_STATUS) onSessionRejected(session)
        return response
    }

    /**
     * Sends a request and answers what came back. [goesLast] is for a write whose answer has to be the server's own:
     * one that moves an item away from the personal tenant, links mail to a space or makes something there from it,
     * confirms an Inbox card into a space or takes that back, deletes something with a credential, starts or ends the
     * sharing of a project, or decides an approval request whose outcome is then followed. It is
     * never queued and goes out only after every change that waits on the device ([OfflineLayer.sendLast]); with
     * [afterSpaceTexts] the note texts of the spaces are among them, for a write after which the device loses a space.
     * [shown] is what the screen shows where a write of a space writes, for the queue to compare with the server's item;
     * it is not sent. [readsOnly] is for a `POST` or `PUT` that only asks, or for a read that [goesLast]: it is not
     * queued, announces nothing and leaves the kept answers as they are.
     */
    suspend fun send(
        method: HttpMethod,
        path: String,
        query: List<Pair<String, String>> = emptyList(),
        body: String? = null,
        extraHeaders: List<Pair<String, String>> = emptyList(),
        bodyContentType: ContentType = ContentType.Application.Json,
        requestTimeoutMillis: Long? = null,
        goesLast: Boolean = false,
        afterSpaceTexts: Boolean = false,
        shown: ShownValues? = null,
        readsOnly: Boolean = false,
        awaitsAnswer: Boolean = false,
    ): ApiResponse {
        val stored = sessionOfCall()
        val session = stored.servedFor(spaceId, method, path) ?: return refusalOf(stored)
        val request = ApiRequest(
            method, path, query, body, extraHeaders, bodyContentType, requestTimeoutMillis, spaceId, shown, readsOnly,
            awaitsAnswer,
            followsItem = currentCoroutineContext()[AsksWhereMovedKey] != null,
        )
        val queued = QueuedRoute.of(method, path)?.takeIf { it.accepts(body) }
        val layer = offline
        val answered = when {
            layer == null -> transmit(session, request)
            goesLast -> layer.sendLast(session, request, afterSpaceTexts) { transmit(session, it) }
            queued != null && !OfflineRoutes.keeps(method, path, spaceId) ->
                layer.write(session, queued, request) { transmit(session, it) }
            else -> dispatch(session, request)
        }
        val response = followed(session, request, answered)
        if (response is ApiResponse.Failure && response.status == UNAUTHORIZED_STATUS) onSessionRejected(session)
        if (response is ApiResponse.Success) {
            if (OfflineRoutes.switchesAppModule(method, path)) {
                loadedAppModules.learn(accountKey(session), response, appModulesSwitched())
            }
            if (!readsOnly && announces(method, path)) changes.announce()
        }
        return response
    }

    /** Sends [request], a read or one the layer does not queue, the way [send] does. */
    private suspend fun dispatch(session: StoredSession, request: ApiRequest): ApiResponse {
        val layer = offline
        return when {
            layer == null -> transmit(session, request)
            currentCoroutineContext()[FromTheDeviceKey] != null -> layer.kept(session, request)
            OfflineRoutes.keeps(request.method, request.path, request.space) ->
                layer.read(session, request) { transmit(session, it) }
            else -> layer.passOn(session, request) { transmit(session, it) }
        }
    }

    /**
     * [answer] to [request], or for a read told that its item moved, in a coroutine that follows moved items
     * ([FollowsMovedItemsKey]), the answer of the tenant the item is in, with its databases named by the ids of this
     * api's tenant.
     */
    private suspend fun followed(session: StoredSession, request: ApiRequest, answer: ApiResponse): ApiResponse {
        val follows = request.method == HttpMethod.Get && currentCoroutineContext()[FollowsMovedItemsKey] != null
        val moved = (answer as? ApiResponse.Failure)?.itemMoved()?.takeIf { follows }
        if (moved == null) return answer
        return when (val there = dispatch(session, request.copy(space = moved.to.space))) {
            is ApiResponse.Success -> renamed(session, there, moved.to.space)
            // Without a usable answer there, the step is one to try again.
            is ApiResponse.Failure -> if (there.kind == FailureKind.UNAVAILABLE) answer else there
        }
    }

    /** [there], an answer of the tenant [tenant], with its databases named by the ids of this api's tenant. */
    private suspend fun renamed(session: StoredSession, there: ApiResponse.Success, tenant: String?): ApiResponse {
        val own = databaseIds(session, spaceId)
        val theirs = databaseIds(session, tenant)
        val translated = theirs.entries.mapNotNull { (key, id) -> own[key]?.let { id to it } }.toMap()
        val body = parseJsonObject(there.body) ?: return there
        val renamed = body.rewritten(change = { node ->
            val database = node.text("databaseId")?.let(translated::get)
            if (database == null) node else JsonObject(node + ("databaseId" to JsonPrimitive(database)))
        })
        return there.copy(body = renamed.toString())
    }

    /** The database ids of the tenant [space] by key, from its kept schema, which is read when none is kept. */
    private suspend fun databaseIds(session: StoredSession, space: String?): Map<String, String> {
        val kept = offline?.store?.keptSchema(accountKey(session), space)
        if (kept != null) return kept.databases()
        val read = dispatch(session, ApiRequest(HttpMethod.Get, SCHEMA_PATH, space = space))
        return parseJsonObject((read as? ApiResponse.Success)?.body).databases()
    }

    /**
     * Sends [request] with the stored session and answers the server's own answer: the layer is not asked, nothing is
     * kept and nothing announced. A `401` refuses the session it was sent with, as for [send].
     */
    internal suspend fun exchange(request: ApiRequest): ApiResponse {
        val session = sessionOfCall() ?: return refusalOf(null)
        val response = transmit(session, request)
        if (response is ApiResponse.Failure && response.status == UNAUTHORIZED_STATUS) onSessionRejected(session)
        return response
    }

    /**
     * Asks the space [space], which is not listed any more, where its item [itemId] is. It goes out past everything a
     * `404` of a space sets off, as it is asked while the list of the spaces is being read.
     */
    internal suspend fun whereIs(space: String, itemId: String, requestTimeoutMillis: Long? = null): ApiResponse {
        val session = sessionOfCall() ?: return refusalOf(null)
        val path = wirePath(space, "/api/items/${itemId.encodeURLPathPart()}")
        return client.send(
            session.serverUrl,
            HttpMethod.Get,
            path,
            session.token,
            requestTimeoutMillis = requestTimeoutMillis,
        )
    }

    /**
     * The properties of the item [itemId] of a space as the device last knew them: those of the newest kept answer,
     * with what the person's own changes acknowledged since wrote. The changes that wait are sent first, no longer than
     * for any read that follows writes. `null` in the personal tenant and when nothing of the item is kept.
     */
    internal suspend fun lastKnown(itemId: String): JsonObject? {
        val space = spaceId
        val layer = offline
        val account = storage.load()?.let(::accountKey)
        if (space == null || layer == null || account == null) return null
        layer.writes.drained()
        return layer.store.queue.lastKnown(account, itemId, space)
    }

    /**
     * Sends [request] to the form of its path that its space names; a `404` of a space reads the spaces list again
     * before it is returned, so what the device kept of a space the person lost is gone by the time the caller sees it.
     */
    private suspend fun transmit(session: StoredSession, request: ApiRequest): ApiResponse {
        val known = moves.known()
        val response = currentCoroutineContext()[ReadCarrier]?.carry(request) ?: client.send(
            session.serverUrl,
            request.method,
            request.wirePath,
            session.token,
            request.query,
            request.body,
            request.extraHeaders,
            request.bodyContentType,
            request.requestTimeoutMillis,
        )
        heed(session, request, response, known)
        return response
    }

    /**
     * Acts on what [response] to [request], sent in [session], tells of moved items and refused spaces. An answer whose
     * session has ended tells the one that followed nothing. [known] are the moves known as the request went out.
     */
    private suspend fun heed(
        session: StoredSession,
        request: ApiRequest,
        response: ApiResponse,
        known: KnownMoves,
    ) {
        if (session != storage.load()) return
        noteMoves(request, response, known)
        if (response is ApiResponse.Failure) refusedOrGone(response, request)
    }

    /**
     * Records what [response] to [request] tells of an item that is in another tenant than the one asked. A read sent
     * before the move was [known] tells only the news of it, which reached whoever asked, as does one whose reader
     * follows the item ([ApiRequest.followsItem]).
     */
    private suspend fun noteMoves(request: ApiRequest, response: ApiResponse, known: KnownMoves) {
        val to = when (response) {
            is ApiResponse.Success -> response.movedTo
            is ApiResponse.Failure -> response.movedTo
        }
        if (to != null && to.space != request.space) {
            val made = (response as? ApiResponse.Success)?.let { createdId(request, it.body) }
            (pathItemId(request.path) ?: made)?.let { moved(it, request.space, to) }
        }
        (response as? ApiResponse.Failure)?.itemMoved()?.let {
            val wasKnown = known.tenantOf(it.itemId, request.space) != request.space
            moved(it.itemId, request.space, it.to, told = wasKnown && !request.followsItem)
        }
    }

    /** A refusal of a write that followed its item is one of the space that answered it. */
    private suspend fun refusedOrGone(response: ApiResponse.Failure, request: ApiRequest) {
        val answered = response.movedTo
        val asked = request.space
        spaces.refused(response, if (answered == null) asked else answered.space, pathItemId(request.path))
        spaces.refreshAfter(response.status, asked)
        // A space the person lost, or whose project came back, answers `404` too: its items are not told as gone.
        val missing = itemReadBy(request).takeIf { response.status == NOT_FOUND_STATUS && answered == null }
        if (missing != null && asked != null && spaces.active?.contains(asked) == true) {
            itemGone(asked, missing, refused = true)
        }
    }

    /** Uploads [body] as the raw body of a `POST`; its media type is the `Content-Type` of the request. */
    suspend fun upload(path: String, body: RawBody, extraHeaders: List<Pair<String, String>>): ApiResponse {
        val stored = sessionOfCall()
        val session = stored.servedFor(spaceId, HttpMethod.Post, path) ?: return refusalOf(stored)
        val request = ApiRequest(HttpMethod.Post, path, extraHeaders = extraHeaders, space = spaceId)
            .let { offline?.outgoing(session, it) ?: it }
        val known = moves.known()
        val response = client.upload(session.serverUrl, request.wirePath, session.token, body, request.extraHeaders)
        heed(session, request, response, known)
        if (response is ApiResponse.Failure && response.status == UNAUTHORIZED_STATUS) onSessionRejected(session)
        if (response is ApiResponse.Success) {
            if (OfflineRoutes.changesKept(HttpMethod.Post, path)) offline?.wrote()
            if (announces(HttpMethod.Post, path)) changes.announce()
        }
        return response
    }

    /** Deletes what is kept of the conversation [threadId] of this space, which the person just took out. */
    internal suspend fun forgetMail(threadId: String) {
        val space = spaceId ?: return
        val account = storage.load()?.let(::accountKey) ?: return
        offline?.dropMail(account, space, MailGone.Named(setOf(threadId)))
    }

    /** Deletes what is kept of the health records of this space, one of which the person just took out. */
    internal suspend fun forgetRecords(itemIds: Set<String>) {
        val space = spaceId ?: return
        val account = storage.load()?.let(::accountKey) ?: return
        offline?.dropMail(account, space, MailGone.Named(itemIds))
    }

    /** Reads the bytes at [path]; [maxBytes] and [requestTimeoutMillis] bound the read ([ApiClient.download]). */
    suspend fun download(path: String, maxBytes: Long? = null, requestTimeoutMillis: Long? = null): ApiBytesResponse {
        val stored = sessionOfCall()
        val session = stored.servedFor(spaceId, HttpMethod.Get, path)
        if (session == null) {
            val refused = refusalOf(stored)
            return ApiBytesResponse.Failure(refused.kind, refused.status)
        }
        val response = client.download(
            session.serverUrl, wirePath(spaceId, path), session.token, maxBytes, requestTimeoutMillis,
        )
        if (response is ApiBytesResponse.Failure && session == storage.load()) {
            spaces.refreshAfter(response.status, spaceId)
        }
        if (response is ApiBytesResponse.Failure && response.status == UNAUTHORIZED_STATUS) onSessionRejected(session)
        return response
    }

    /**
     * Where a player reads the bytes at [path] from, and the authorization it sends: the stored server and token, and
     * the path in the tenant's form, so a space's blob is read from the space. Nothing is requested here.
     */
    fun playbackSource(path: String): RepositoryResult<PlaybackSource> {
        val stored = storage.load()
        val session = stored.servedFor(spaceId, HttpMethod.Get, path)
            ?: return RepositoryResult.Failure(refusalOf(stored).kind)
        return RepositoryResult.Content(
            PlaybackSource(session.serverUrl + wirePath(spaceId, path), "Bearer ${session.token}"),
        )
    }

    /**
     * Opens the WebSocket [path] with the stored session and runs [session] on it (see [ApiClient.openSocket]), and
     * returns how it ended. It returns `null`, and nothing should reconnect, when nobody is signed in (nothing is
     * opened) or when the server refused the session the socket was opened with; then [onSessionRejected] has run with it,
     * as for a `401` of [send].
     * The server refuses it by closing the socket with [SESSION_REVOKED_CLOSE_CODE], or by answering the handshake
     * with `401`. A failed handshake does not say which status it got on every engine, so after one the session is
     * checked with `GET /api/auth/session`, whose `401` is the refusal.
     */
    suspend fun openSocket(path: String, session: suspend (DefaultClientWebSocketSession) -> Unit): SocketEnd? {
        val stored = storage.load() ?: return null
        var opened = false
        val end = client.openSocket(stored.serverUrl, path, stored.token) { socket ->
            opened = true
            session(socket)
        }
        val rejected = when {
            end is SocketEnd.Closed && end.code == SESSION_REVOKED_CLOSE_CODE -> {
                onSessionRejected(stored)
                true
            }
            end is SocketEnd.Failed && !opened -> sessionRefused(stored)
            else -> false
        }
        return end.takeUnless { rejected }
    }

    /**
     * Whether the session check answers `401` to [session], which then is refused ([onSessionRejected]). It asks with
     * [session] also when another one is stored by now, whose answer would say nothing of the one the socket had.
     */
    private suspend fun sessionRefused(session: StoredSession): Boolean {
        val check = dispatch(session, ApiRequest(HttpMethod.Get, SESSION_PATH))
        val refused = check is ApiResponse.Failure && check.status == UNAUTHORIZED_STATUS
        if (refused) onSessionRejected(session)
        return refused
    }

    internal companion object {
        const val UNAUTHORIZED_STATUS = 401
        const val NOT_FOUND_STATUS = 404

        private const val SCHEMA_PATH = "/api/schema"

        /** Answers `401` for a session the server no longer knows. */
        const val SESSION_PATH = "/api/auth/session"

        /** The close code of `WS /api/sync` for a revoked session, outside the range the protocol reserves. */
        const val SESSION_REVOKED_CLOSE_CODE: Short = 4401

        /**
         * Whether a successful [method] on [path] changed what a screen shows. Reads are not changes, nor are the
         * `POST`s that only read (a query, a count, the facet counts of a collection, a search, the preview of a
         * project's mail signals), the raw staging of a blob (the item it belongs to is created by a later request),
         * the saving of a page's own text (the diary's day page, which its load ensures with a `PUT`, and an item's
         * `page.md`), which no list shows, the registration of this device for push, and the history upload of a
         * mailbox (`history-index`), whose leases change nothing shown and whose slices, every few seconds while it
         * runs, add only history older than the 90 days the server imports itself.
         */
        fun announces(method: HttpMethod, path: String): Boolean {
            if (method == HttpMethod.Get || method == HttpMethod.Head) return false
            val route = path.substringBefore('?')
            return !(
                route.endsWith("/query") ||
                    route.endsWith("/count") ||
                    route.endsWith("/facets") ||
                    route.endsWith("/signals/preview") ||
                    route.startsWith("/api/search") ||
                    route == "/api/blobs" ||
                    route.endsWith("/doc") ||
                    route.endsWith("/page.md") ||
                    route.startsWith("/api/push-subscriptions") ||
                    route.contains("/history-index")
                )
        }
    }
}

/**
 * Whether nothing was sent, as the account the request was for is not the one signed in. It says nothing of the
 * server, so it is asked before a missing status is taken for no answer.
 */
internal fun ApiResponse.isHeldBack(): Boolean =
    this is ApiResponse.Failure && kind == FailureKind.UNAUTHORIZED && status == null

/**
 * Whether this coroutine works for [account]. One that works for nobody yet works for it from now on, and one that
 * names no account works for whoever is signed in.
 */
internal suspend fun worksFor(account: String): Boolean =
    currentCoroutineContext()[WrittenForKey]?.admits(account) != false

private val ITEM_ITSELF = Regex("/api/items/([^/]+)")

/** The item [request] reads on its own, or `null` for any other request, a list among them. */
private fun itemReadBy(request: ApiRequest): String? =
    request.path.takeIf { request.method == HttpMethod.Get }?.let(ITEM_ITSELF::matchEntire)?.groupValues?.get(1)

/** The session [this], unless a request of [path] of the tenant of [spaceId] is not served there: not sent at all. */
private fun StoredSession?.servedFor(spaceId: String?, method: HttpMethod, path: String): StoredSession? =
    this?.takeIf { spaceId == null || SpaceRoutes.serves(method, path) }

/** What a request answers that is not sent: unauthorized without a session, else not found, as the server would. */
private fun refusalOf(stored: StoredSession?): ApiResponse.Failure = if (stored == null) {
    ApiResponse.Failure(FailureKind.UNAUTHORIZED, null)
} else {
    ApiResponse.Failure(FailureKind.NOT_FOUND, AuthenticatedApi.NOT_FOUND_STATUS)
}

/** Sends [request], which is outside the offline set and not queued; a read waits until the queue is sent. */
private suspend fun OfflineLayer.passOn(
    session: StoredSession,
    request: ApiRequest,
    transmit: suspend (ApiRequest) -> ApiResponse,
): ApiResponse {
    val response = transmit(outgoing(session, request))
    val changesKept = !request.readsOnly && OfflineRoutes.changesKept(request.method, request.path)
    if (response is ApiResponse.Success && changesKept) wrote() else observed(response)
    return response
}

private fun wirePath(spaceId: String?, path: String): String = spaceId?.let { "/api/spaces/$it$path" } ?: path

/** A `404` of a request of [space] may mean the person is no member of it any more: the list is read again. */
private suspend fun SpaceMembership.refreshAfter(status: Int?, space: String?) {
    if (space != null && status == AuthenticatedApi.NOT_FOUND_STATUS) refresh(unlisted = space)
}
