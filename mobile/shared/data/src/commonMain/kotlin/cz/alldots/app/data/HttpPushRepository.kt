package cz.alldots.app.data

import cz.alldots.app.core.ApnsEnvironment
import cz.alldots.app.core.AppPlatform
import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.BadgeCounts
import cz.alldots.app.domain.PushRepository
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.map
import cz.alldots.app.domain.then
import io.ktor.http.HttpMethod
import io.ktor.http.encodeURLPathPart
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString

/**
 * `POST /api/push-subscriptions` and `POST /api/push-subscriptions/:id/revoke` for this device's APNs token, and
 * `GET /api/badge-counts`.
 */
class HttpPushRepository(private val api: AuthenticatedApi) : PushRepository {

    override suspend fun register(
        deviceToken: String,
        environment: ApnsEnvironment,
        platform: AppPlatform,
    ): RepositoryResult<String> {
        val body = ApiJson.encodeToString(
            PushSubscriptionRequest(
                channel = "apns",
                platform = platform.wireName,
                deviceToken = deviceToken,
                apnsEnvironment = environment.wireName,
            ),
        )
        return api.send(HttpMethod.Post, SUBSCRIPTIONS_PATH, body = body).decode<PushSubscriptionResponse>()
            .then { answer ->
                val id = answer.subscription.id
                if (id.isBlank()) RepositoryResult.Failure(FailureKind.INVALID_DATA) else RepositoryResult.Content(id)
            }
    }

    override suspend fun revoke(subscriptionId: String): RepositoryResult<Unit> =
        api.send(HttpMethod.Post, "$SUBSCRIPTIONS_PATH/${subscriptionId.encodeURLPathPart()}/revoke").ignoreBody()

    override suspend fun badgeCounts(): RepositoryResult<BadgeCounts> =
        api.send(HttpMethod.Get, BADGE_COUNTS_PATH).decode<BadgeCountsDto>()
            .map { BadgeCounts(it.pendingApprovals, it.pendingInvites, it.openInboxItems) }

    private companion object {
        const val SUBSCRIPTIONS_PATH = "/api/push-subscriptions"
        const val BADGE_COUNTS_PATH = "/api/badge-counts"
    }
}

@Serializable
private data class PushSubscriptionRequest(
    val channel: String,
    val platform: String,
    val deviceToken: String,
    val apnsEnvironment: String,
)

@Serializable
private data class PushSubscriptionResponse(val subscription: PushSubscriptionDto)

@Serializable
private data class PushSubscriptionDto(val id: String)

@Serializable
private data class BadgeCountsDto(
    val pendingApprovals: Int = 0,
    val pendingInvites: Int = 0,
    val openInboxItems: Int = 0,
)
