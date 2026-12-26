package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.Tenant
import cz.alldots.app.domain.spaceId
import io.ktor.http.HttpMethod
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlin.concurrent.atomics.AtomicReference
import kotlin.concurrent.atomics.ExperimentalAtomicApi

/** One request of one tenant. */
internal data class TenantRequest(
    val tenant: Tenant,
    val method: HttpMethod,
    val path: String,
    val query: List<Pair<String, String>> = emptyList(),
    val body: String? = null,
)

/**
 * The reads of several tenants, each through the api of its own tenant ([api]), so an answer is kept under the key a
 * screen of that tenant asks with. It is the one place that knows how many requests a read of several tenants makes.
 */
@OptIn(ExperimentalAtomicApi::class)
internal class TenantReads(private val api: (Tenant) -> AuthenticatedApi) {
    /** The item api of each tenant and the epoch of its space it was made in; it remembers the database ids. */
    private val itemApis = AtomicReference<Map<Tenant, Pair<Int, ItemsApi>>>(emptyMap())

    /**
     * Sends [requests] side by side and answers them in their order; where a space is asked too, those a batch takes
     * go out together ([batched]). The answer of a space the device lost while its request was out is a failure, so
     * nothing of a lost space is handed on.
     */
    suspend fun send(requests: List<TenantRequest>): List<ApiResponse> =
        if (requests.all { it.tenant == Tenant.Personal }) {
            sideBySide(requests)
        } else {
            api(Tenant.Personal).batched { sideBySide(requests) }
        }

    private suspend fun sideBySide(requests: List<TenantRequest>): List<ApiResponse> = coroutineScope {
        requests.map { request -> async { send(request) } }.awaitAll()
    }

    private suspend fun send(request: TenantRequest): ApiResponse {
        val tenantApi = api(request.tenant)
        val epoch = tenantApi.epochOf(request.tenant)
        val answer = tenantApi.send(request.method, request.path, request.query, request.body)
        return if (epochOf(request.tenant) == epoch) {
            answer
        } else {
            ApiResponse.Failure(FailureKind.NOT_FOUND, AuthenticatedApi.NOT_FOUND_STATUS)
        }
    }

    /** How many times the device lost the space of [tenant]; `0` for the personal one. */
    fun epochOf(tenant: Tenant): Int = api(tenant).epochOf(tenant)

    /**
     * The id of the system database [key] of [tenant], as its kept schema names it, else read and remembered for the
     * session.
     */
    suspend fun databaseId(tenant: Tenant, key: String): RepositoryResult<String> =
        api(tenant).keptDatabaseId(key)?.let { RepositoryResult.Content(it) } ?: itemsOf(tenant).databaseId(key)

    private fun itemsOf(tenant: Tenant): ItemsApi {
        val tenantApi = api(tenant)
        val epoch = tenantApi.epochOf(tenant)
        while (true) {
            val current = itemApis.load()
            current[tenant]?.takeIf { it.first == epoch }?.let { return it.second }
            val made = ItemsApi(tenantApi)
            if (itemApis.compareAndSet(current, current + (tenant to (epoch to made)))) return made
        }
    }

    private fun AuthenticatedApi.epochOf(tenant: Tenant): Int = tenant.spaceId?.let { spaceEpoch(it) } ?: 0
}
