package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.RepositoryResult
import kotlinx.coroutines.withContext
import kotlin.coroutines.AbstractCoroutineContextElement
import kotlin.coroutines.CoroutineContext

/**
 * The reads one note editor makes besides the text of its page, each sent where the item is now, as [OfflinePages]
 * reads the text: the editor stays bound to the tenant of [api] while somebody types in it, also after its item moved.
 *
 * A move that was known before the editor opened is told once more on [AuthenticatedApi.movedItems], once for each
 * item, as the app still has to show the item at its new address. One learned later is told as it is learned.
 */
class MovedItemReads(private val api: AuthenticatedApi) {
    private val knownAtOpening = api.moves.known()
    private val told = mutableSetOf<String>()

    /**
     * What [ask] reads of [itemId] with the api of the tenant the item is in. When the device learns of a move
     * meanwhile, as from a `410` of the first read, it is asked again there. Without a connection, and with nothing
     * kept there, the device answers from what it still keeps of the tenant of [api], without a request.
     */
    suspend fun <T> read(
        itemId: String,
        ask: suspend (AuthenticatedApi) -> RepositoryResult<T>,
    ): RepositoryResult<T> {
        val asked = api.spaceId
        val id = api.lastingId(itemId)
        var tenant = api.moves.tenantOf(id, asked)
        if (knownAtOpening.tenantOf(id, asked) != asked && tenant != asked && told.add(id)) {
            api.moves.told(id, asked, tenant)
        }
        var answer = withContext(AsksWhereMoved) { ask(api.at(tenant)) }
        var followed = 0
        while (followed < MAX_FOLLOWED_MOVES && api.moves.tenantOf(id, asked) != tenant) {
            tenant = api.moves.tenantOf(id, asked)
            answer = withContext(AsksWhereMoved) { ask(api.at(tenant)) }
            followed += 1
        }
        val isUnanswered = (answer as? RepositoryResult.Failure)?.kind == FailureKind.UNAVAILABLE
        if (tenant == asked || !isUnanswered || api.offline?.isOffline() != true) return answer
        val kept = withContext(FromTheDevice) { ask(api) }
        return if (kept is RepositoryResult.Content) kept else answer
    }

    /** The api of the tenant [space] of the same window. */
    private fun AuthenticatedApi.at(space: String?): AuthenticatedApi = when (space) {
        spaceId -> this
        null -> personal
        else -> inSpace(space)
    }
}

/** Marks a coroutine whose requests are sent again where the item is once they are told that it moved. */
internal object AsksWhereMoved : AbstractCoroutineContextElement(AsksWhereMovedKey)

internal object AsksWhereMovedKey : CoroutineContext.Key<AsksWhereMoved>

/** Marks a coroutine whose reads of the offline set are answered from what the device keeps alone. */
internal object FromTheDevice : AbstractCoroutineContextElement(FromTheDeviceKey)

internal object FromTheDeviceKey : CoroutineContext.Key<FromTheDevice>
