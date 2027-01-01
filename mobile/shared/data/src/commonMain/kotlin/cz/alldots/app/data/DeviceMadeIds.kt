package cz.alldots.app.data

import cz.alldots.app.core.StoredSession
import cz.alldots.app.domain.LastingIds
import io.ktor.http.HttpMethod
import kotlinx.serialization.json.JsonElement

/**
 * [request], one outside the offline set that is about to go out with [session], with every id the device made
 * that the server answered replaced by the server's id. A read first waits for the queue
 * ([OfflineWrites.drained]), and so does a request that names something whose creation still waits.
 */
internal suspend fun OfflineLayer.outgoing(session: StoredSession, request: ApiRequest): ApiRequest {
    val account = accountKey(session)
    val names = store.queue.state(account)?.createsWhatIsNamedBy(request) == true
    if (request.method == HttpMethod.Get || names) writes.drained()
    return store.queue.state(account)?.let { request.resolved(it.ids) } ?: request
}

/** The id the server gave what the device made as [id], or [id] itself while the server has not answered it. */
internal suspend fun AuthenticatedApi.lastingId(id: String): String {
    val account = session()?.let(::accountKey) ?: return id
    return offline?.store?.queue?.state(account)?.ids?.get(id) ?: id
}

/** [reference] with every id the device made that the server answered replaced by the server's id. */
internal suspend fun AuthenticatedApi.withServerIds(reference: String): String {
    val account = session()?.let(::accountKey) ?: return reference
    return offline?.store?.queue?.state(account)?.let { reference.swapped(it.ids) } ?: reference
}

/** [lastingId] for the screens, which compare on the device an id they were opened with. */
val AuthenticatedApi.lastingIds: LastingIds get() = LastingIds { lastingId(it) }

/** [this] request with every id of [ids] replaced by the server's id in its path, query, headers and body. */
internal fun ApiRequest.resolved(ids: Map<String, String>): ApiRequest {
    if (ids.isEmpty()) return this
    return copy(
        path = path.swapped(ids),
        query = query.map { (name, value) -> name to value.swapped(ids) },
        body = body?.swapped(ids),
        extraHeaders = extraHeaders.map { (name, value) -> name to value.swapped(ids) },
    )
}

/** [this] values by property key with every id of [ids] in them replaced by the server's id. */
internal fun Map<String, JsonElement>.resolvedValues(ids: Map<String, String>): Map<String, JsonElement> =
    if (ids.isEmpty()) this else mapValues { (_, value) -> ApiJson.parseToJsonElement(value.toString().swapped(ids)) }

/**
 * Whether the creation of what [reference] names still waits for the server: an item by the id the device made for it,
 * or a day of a series made on the device.
 */
internal suspend fun OfflineLayer.creationWaits(account: String, reference: String): Boolean =
    store.queue.state(account)?.writes.orEmpty().any { write -> write.newId != null && write.newId in reference }

private fun String.swapped(ids: Map<String, String>): String =
    ids.entries.fold(this) { text, (local, server) -> text.replace(local, server) }

/** Whether a write still waits that creates something [request] names by the id the device made for it. */
private fun QueueState.createsWhatIsNamedBy(request: ApiRequest): Boolean {
    val texts = listOfNotNull(request.path, request.body) + (request.query + request.extraHeaders).map { it.second }
    return writes.any { write -> write.newId != null && texts.any { write.newId in it } }
}
