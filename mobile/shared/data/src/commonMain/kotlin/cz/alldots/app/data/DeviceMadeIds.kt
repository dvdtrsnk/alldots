package cz.alldots.app.data

import cz.alldots.app.core.StoredSession
import io.ktor.http.HttpMethod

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

/** [this] request with every id of [ids] replaced by the server's id in its path, query, headers and body. */
internal fun ApiRequest.resolved(ids: Map<String, String>): ApiRequest {
    if (ids.isEmpty()) return this
    fun String.swapped() = ids.entries.fold(this) { text, (local, server) -> text.replace(local, server) }
    return copy(
        path = path.swapped(),
        query = query.map { (name, value) -> name to value.swapped() },
        body = body?.swapped(),
        extraHeaders = extraHeaders.map { (name, value) -> name to value.swapped() },
    )
}

/** Whether a write still waits that creates something [request] names by the id the device made for it. */
private fun QueueState.createsWhatIsNamedBy(request: ApiRequest): Boolean {
    val texts = listOfNotNull(request.path, request.body) + (request.query + request.extraHeaders).map { it.second }
    return writes.any { write -> write.newId != null && texts.any { write.newId in it } }
}
