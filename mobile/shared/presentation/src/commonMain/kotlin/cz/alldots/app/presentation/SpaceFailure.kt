package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.SpaceRefusal
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SpaceOutcome

/**
 * A request about a space that did not go through: [refusal] is the reason the server gave, otherwise [kind] is the
 * expected failure, or `null` for an exception nobody expects.
 */
data class SpaceFailure(val kind: FailureKind?, val refusal: SpaceRefusal? = null)

/** A request about a space as a screen keeps it: the value, or the failure. */
internal sealed interface SpaceWrite<out T> {
    data class Done<out T>(val value: T) : SpaceWrite<T>

    data class Failed(val failure: SpaceFailure) : SpaceWrite<Nothing>
}

/** Runs [call] through [answer] and folds the refusal, the failure kind and an unexpected exception into one value. */
internal suspend fun <T> spaceWrite(call: suspend () -> RepositoryResult<SpaceOutcome<T>>): SpaceWrite<T> =
    when (val result = answer(call)) {
        is Answer.Rejected -> SpaceWrite.Failed(SpaceFailure(result.kind))
        is Answer.Done -> when (val outcome = result.value) {
            is SpaceOutcome.Done -> SpaceWrite.Done(outcome.value)
            is SpaceOutcome.Refused -> SpaceWrite.Failed(SpaceFailure(null, outcome.refusal))
        }
    }
