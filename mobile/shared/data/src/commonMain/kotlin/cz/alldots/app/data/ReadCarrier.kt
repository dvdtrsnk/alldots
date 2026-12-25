package cz.alldots.app.data

import kotlin.coroutines.AbstractCoroutineContextElement
import kotlin.coroutines.CoroutineContext

/**
 * Another way for the requests of a coroutine to reach the server, such as one that sends many reads in one. A request
 * it does not [carry] goes out as any other.
 */
internal abstract class ReadCarrier : AbstractCoroutineContextElement(ReadCarrier) {
    /** The answer of [request], or `null` when it is not carried. */
    abstract suspend fun carry(request: ApiRequest): ApiResponse?

    companion object Key : CoroutineContext.Key<ReadCarrier>
}
