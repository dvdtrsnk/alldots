package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.MailSpaceRefusal
import cz.alldots.app.domain.MailSpaceOutcome
import cz.alldots.app.domain.MailSpaceProject
import cz.alldots.app.domain.MailSpaceSharing
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.mailAttempt

/** A write that names a space as a screen keeps it: the value, or why it did not go through. */
internal sealed interface MailSpaceWrite<out T> {
    data class Done<out T>(val value: T) : MailSpaceWrite<T>

    data class Failed(val failure: MailSpaceFailure) : MailSpaceWrite<Nothing>
}

/** Whether the server carried the write out or gave a [MailSpaceRefusal], so the link may not be the one shown. */
internal val MailSpaceWrite<*>.wasAnswered: Boolean
    get() = this is MailSpaceWrite.Done || (this as? MailSpaceWrite.Failed)?.failure?.refusal != null

/** Runs a write that names a space, through [mailAttempt]. */
internal suspend fun <T> mailSpaceWrite(
    call: suspend () -> RepositoryResult<MailSpaceOutcome<T>>,
): MailSpaceWrite<T> = when (val answer = mailAttempt(call)) {
    is RepositoryResult.Content -> when (val outcome = answer.value) {
        is MailSpaceOutcome.Done -> MailSpaceWrite.Done(outcome.value)
        is MailSpaceOutcome.Refused ->
            MailSpaceWrite.Failed(MailSpaceFailure(FailureKind.REJECTED, refusal = outcome.refusal))
        is MailSpaceOutcome.Unavailable ->
            MailSpaceWrite.Failed(MailSpaceFailure(FailureKind.UNAVAILABLE, unavailable = outcome.reason))
    }
    is RepositoryResult.Failure -> MailSpaceWrite.Failed(MailSpaceFailure(answer.kind))
    null -> MailSpaceWrite.Failed(MailSpaceFailure(null))
}

internal fun MailSpaceProject.toRef() = MailSpaceProjectRef(spaceId, projectId)

internal fun MailSpaceProjectRef.toDomain() = MailSpaceProject(spaceId, projectId)

/** [this] with its names read; what cannot be read now stays as it was shown. */
internal suspend fun MailSpaceProjectView.named(sharing: MailSpaceSharing): MailSpaceProjectView {
    val answer = mailAttempt { RepositoryResult.Content(sharing.names(project.toDomain())) }
    val names = (answer as? RepositoryResult.Content)?.value
    val read = names?.project as? RepositoryResult.Content
    val phase = when {
        read == null -> when (phase) {
            MailSpaceProjectPhase.READY, MailSpaceProjectPhase.UNAVAILABLE -> phase
            MailSpaceProjectPhase.LOADING, MailSpaceProjectPhase.ERROR -> MailSpaceProjectPhase.ERROR
        }
        read.value == null -> MailSpaceProjectPhase.UNAVAILABLE
        else -> MailSpaceProjectPhase.READY
    }
    return copy(
        phase = phase,
        projectName = if (read == null) projectName else read.value,
        spaceName = names?.spaceName ?: spaceName,
    )
}
