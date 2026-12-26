package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.ProjectSharingRefusal
import cz.alldots.app.core.SpaceRefusal
import cz.alldots.app.domain.ProjectSharingOutcome
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SpaceOutcome

/**
 * A request about the sharing of a project that did not go through: [refusal] is the reason the server gave, otherwise
 * [kind] is the expected failure, or `null` for an exception nobody expects.
 */
data class ProjectSharingFailure(val kind: FailureKind?, val refusal: ProjectSharingRefusal? = null)

/** A request about the sharing or the members of a project as a screen keeps it: the value, or the failure. */
internal sealed interface SharingAnswer<out T> {
    data class Done<out T>(val value: T) : SharingAnswer<T>

    data class Failed(val failure: ProjectSharingFailure) : SharingAnswer<Nothing>
}

/** [next] of the value of [this]; a failure stays. */
internal inline fun <T, R> SharingAnswer<T>.then(next: (T) -> SharingAnswer<R>): SharingAnswer<R> = when (this) {
    is SharingAnswer.Done -> next(value)
    is SharingAnswer.Failed -> this
}

internal suspend fun <T> sharingAnswer(
    call: suspend () -> RepositoryResult<ProjectSharingOutcome<T>>,
): SharingAnswer<T> = when (val result = answer(call)) {
    is Answer.Rejected -> SharingAnswer.Failed(ProjectSharingFailure(result.kind))
    is Answer.Done -> when (val outcome = result.value) {
        is ProjectSharingOutcome.Done -> SharingAnswer.Done(outcome.value)
        is ProjectSharingOutcome.Refused -> SharingAnswer.Failed(ProjectSharingFailure(null, outcome.refusal))
    }
}

/** A request of the members of the shared project, whose refusals are those of a space. */
internal suspend fun <T> memberAnswer(call: suspend () -> RepositoryResult<SpaceOutcome<T>>): SharingAnswer<T> =
    when (val written = spaceWrite(call)) {
        is SpaceWrite.Done -> SharingAnswer.Done(written.value)
        is SpaceWrite.Failed -> SharingAnswer.Failed(written.failure.toSharingFailure())
    }

internal fun SpaceFailure.toSharingFailure() = ProjectSharingFailure(kind, refusal?.toSharingRefusal())

internal fun SpaceRefusal.toSharingRefusal(): ProjectSharingRefusal = when (this) {
    SpaceRefusal.NOT_FOUND -> ProjectSharingRefusal.NOT_FOUND
    SpaceRefusal.OWNER_REQUIRED -> ProjectSharingRefusal.OWNER_REQUIRED
    SpaceRefusal.OWNER_CANNOT_LEAVE -> ProjectSharingRefusal.OWNER_CANNOT_LEAVE
    SpaceRefusal.MEMBER_IS_OWNER -> ProjectSharingRefusal.MEMBER_IS_OWNER
    SpaceRefusal.RATE_LIMITED -> ProjectSharingRefusal.RATE_LIMITED
    SpaceRefusal.VALIDATION_FAILED -> ProjectSharingRefusal.VALIDATION_FAILED
    SpaceRefusal.TRANSFER_RUNNING -> ProjectSharingRefusal.TRANSFER_RUNNING
}
