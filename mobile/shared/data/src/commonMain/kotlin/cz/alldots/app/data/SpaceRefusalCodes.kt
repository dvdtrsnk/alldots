package cz.alldots.app.data

import cz.alldots.app.core.SpaceRefusal
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SpaceOutcome
import cz.alldots.app.domain.map

/** The error codes the space routes refuse with, as the server names them. */
private val SPACE_REFUSALS = mapOf(
    "not_found" to SpaceRefusal.NOT_FOUND,
    SPACE_OWNER_REQUIRED_CODE to SpaceRefusal.OWNER_REQUIRED,
    "space_owner_cannot_leave" to SpaceRefusal.OWNER_CANNOT_LEAVE,
    "space_member_is_owner" to SpaceRefusal.MEMBER_IS_OWNER,
    "rate_limited" to SpaceRefusal.RATE_LIMITED,
    "validation_failed" to SpaceRefusal.VALIDATION_FAILED,
    "project_transfer_running" to SpaceRefusal.TRANSFER_RUNNING,
)

private const val NOT_FOUND_STATUS = 404

/** The error code of a `403` that refuses a write of a space because the member is a viewer there. */
internal const val SPACE_READ_ONLY_CODE = "space_read_only"

/** The error code of a `403` that refuses a request about a space because only its owner may make it. */
internal const val SPACE_OWNER_REQUIRED_CODE = "space_owner_required"

/**
 * The answer of a request about a space: a success decoded as [T] by [decodeSuccess] is [SpaceOutcome.Done], an error
 * answer with a known code is [SpaceOutcome.Refused] (so is any `404`, which the server answers `not_found`), and any
 * other failure stays its [cz.alldots.app.core.FailureKind].
 */
internal fun <T> ApiResponse.spaceOutcome(
    decodeSuccess: ApiResponse.() -> RepositoryResult<T>,
): RepositoryResult<SpaceOutcome<T>> {
    val failure = this as? ApiResponse.Failure
    val refusal = failure?.errorCode()?.let(SPACE_REFUSALS::get)
        ?: SpaceRefusal.NOT_FOUND.takeIf { failure?.status == NOT_FOUND_STATUS }
    return if (refusal == null) {
        decodeSuccess().map { SpaceOutcome.Done(it) }
    } else {
        RepositoryResult.Content(SpaceOutcome.Refused(refusal))
    }
}
