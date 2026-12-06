package cz.alldots.app.domain

import cz.alldots.app.core.ApnsEnvironment
import cz.alldots.app.core.AppPlatform

/** What the app icon may count, before the person's badge switches pick from it. */
data class BadgeCounts(val pendingApprovals: Int, val pendingInvites: Int, val openInboxItems: Int)

/** The push subscription of this device and the counts of its icon. */
interface PushRepository {
    /** Registers [deviceToken] for the signed-in person and answers the id of its subscription. */
    suspend fun register(
        deviceToken: String,
        environment: ApnsEnvironment,
        platform: AppPlatform,
    ): RepositoryResult<String>

    suspend fun revoke(subscriptionId: String): RepositoryResult<Unit>

    suspend fun badgeCounts(): RepositoryResult<BadgeCounts>
}
