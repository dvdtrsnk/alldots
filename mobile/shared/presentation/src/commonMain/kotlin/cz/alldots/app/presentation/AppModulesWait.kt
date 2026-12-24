package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withTimeoutOrNull

/** How long a read that found nothing waits for the window to learn its app modules; their own read takes 5 s at most. */
internal const val APP_MODULES_WAIT_MILLIS = 6_000L

/**
 * What [read] comes to. Until the window has learned which app modules are on ([modulesLoaded]), the schema leaves out
 * the databases they own, so a screen restored at launch may find nothing for that reason alone: a "not found" read
 * before then is read once more when the list is loaded, or when it does not come in time.
 */
internal suspend fun <T> answerOnceModulesLoaded(
    modulesLoaded: Flow<Boolean>,
    read: suspend () -> Answer<T>,
): Answer<T> {
    val loaded = modulesLoaded.first()
    val answered = read()
    if (loaded || (answered as? Answer.Rejected)?.kind != FailureKind.NOT_FOUND) return answered
    withTimeoutOrNull(APP_MODULES_WAIT_MILLIS) { modulesLoaded.first { it } }
    return read()
}
