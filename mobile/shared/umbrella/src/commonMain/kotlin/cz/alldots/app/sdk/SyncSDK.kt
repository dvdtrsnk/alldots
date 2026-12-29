package cz.alldots.app.sdk

import cz.alldots.app.data.SpaceItem
import cz.alldots.app.data.SyncSocket
import cz.alldots.app.domain.MovedItem
import cz.alldots.app.domain.Tenant
import cz.alldots.app.presentation.SyncStatusViewModel
import cz.alldots.app.presentation.SyncStatusViewModelFactory
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.map

/**
 * The item [itemId] is in the tenant [to] now and was in [from], `null` being the person's own. With [everything] the
 * whole shared project came back: [itemId] is its root project and everything of [from] is in [to].
 */
data class MovedItemEvent(val itemId: String, val from: String?, val to: String?, val everything: Boolean)

/** The item [itemId] of the space [spaceId]. */
data class SpaceItemRef(val spaceId: String, val itemId: String)

/**
 * The sync socket of one window and the status of its changes; [HomeSDK.sync] hands it out. Its owner starts the
 * socket when the window comes to the foreground and stops it when the window goes to the background or away. Call
 * both on the main thread.
 */
class SyncSDK internal constructor(
    private val socket: SyncSocket,
    private val statusViewModels: SyncStatusViewModelFactory,
) {
    /**
     * Connects with the signed-in session and stays connected, reconnecting after a drop, until [stop]. Signed out,
     * it does nothing; call it again after signing in. While it already runs, it does nothing either.
     */
    fun start() = socket.start()

    /** Closes the socket with a normal close frame; nothing reconnects until the next [start]. */
    fun stop() = socket.stop()

    internal suspend fun stopAndJoin() = socket.stopAndJoin()

    /** Each item the device learns to be in another tenant, and again each time a read is told so. */
    val movedItems: Flow<MovedItemEvent> get() = socket.movedItems.map(MovedItem::toEvent)

    /** The id of each space the person lost, not one whose shared project came back to them. */
    val goneSpaces: Flow<String> get() = socket.goneSpaces

    /** The name of the project of a space of [goneSpaces], `null` when the device keeps none. */
    fun goneProjectName(spaceId: String): String? = socket.goneProjectName(spaceId)

    /** Each item of a space that the server says is gone: deleted, or no longer found by a read of it. */
    val goneItems: Flow<SpaceItemRef> get() = socket.goneItems.map { SpaceItemRef(it.space, it.itemId) }

    /**
     * The app keeps a name of exactly [items]. After a connect, those the server names as changed, or all of a space
     * whose changes it cannot tell, are read, so that [goneItems] tells the deleted ones.
     */
    fun keepsNamesOf(items: List<SpaceItemRef>) =
        socket.keepsNamesOf(items.mapTo(mutableSetOf()) { SpaceItem(it.spaceId, it.itemId) })

    /**
     * Whether the window is offline and how many of its changes wait or were refused; one new ViewModel per call,
     * which the caller owns. Without a data directory it is always online with nothing waiting.
     */
    fun statusViewModel(): SyncStatusViewModel = statusViewModels.syncStatusViewModel()
}

private fun MovedItem.toEvent() = MovedItemEvent(itemId, from.spaceId(), to.spaceId(), everything)

private fun Tenant.spaceId(): String? = when (this) {
    Tenant.Personal -> null
    is Tenant.Space -> id
}
