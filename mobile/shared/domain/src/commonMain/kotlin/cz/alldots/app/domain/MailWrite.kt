package cz.alldots.app.domain

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.MailRefusal
import kotlinx.coroutines.CancellationException

/** A mail call's answer as its caller keeps it: the value, or the failure with the refusal behind it. */
sealed interface MailWrite<out T> {
    data class Done<out T>(val value: T) : MailWrite<T>

    /**
     * [failure] is `null` for an exception nobody expects; [refusal] names the reason the server gave, and then
     * [failure] is [FailureKind.REJECTED].
     */
    data class Failed(val failure: FailureKind?, val refusal: MailRefusal? = null) : MailWrite<Nothing>
}

/** The answer of [mailAttempt] as a [MailWrite]; `null` (an unexpected exception) fails without a kind. */
fun <T> RepositoryResult<T>?.toWrite(): MailWrite<T> = when (this) {
    is RepositoryResult.Content -> MailWrite.Done(value)
    is RepositoryResult.Failure -> MailWrite.Failed(kind)
    null -> MailWrite.Failed(null)
}

/** Runs a mail write the server may refuse for a known reason, through [mailAttempt]. */
suspend fun <T> mailWrite(call: suspend () -> RepositoryResult<MailOutcome<T>>): MailWrite<T> =
    when (val written = mailAttempt(call).toWrite()) {
        is MailWrite.Done -> when (val outcome = written.value) {
            is MailOutcome.Done -> MailWrite.Done(outcome.value)
            is MailOutcome.Refused -> MailWrite.Failed(FailureKind.REJECTED, outcome.refusal)
        }
        is MailWrite.Failed -> written
    }

/**
 * Runs a repository call and answers `null` when it crashed with an exception nobody expects, so that the caller can
 * fail without a kind. Cancellation is never turned into an answer.
 */
suspend fun <T> mailAttempt(call: suspend () -> RepositoryResult<T>): RepositoryResult<T>? = try {
    call()
} catch (cancelled: CancellationException) {
    throw cancelled
} catch (_: Exception) {
    null
}

/** Runs [next] with the value of a write that went through; a failed one stays as it is. */
inline fun <A, B> MailWrite<A>.then(next: (A) -> MailWrite<B>): MailWrite<B> = when (this) {
    is MailWrite.Done -> next(value)
    is MailWrite.Failed -> this
}
