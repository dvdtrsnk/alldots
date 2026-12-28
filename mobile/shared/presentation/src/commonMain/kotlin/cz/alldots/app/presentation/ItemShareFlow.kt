package cz.alldots.app.presentation

import cz.alldots.app.core.EventShareRefusal
import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.ProjectRef
import cz.alldots.app.domain.EventShareOutcome
import cz.alldots.app.domain.EventSharing
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SharedEvent
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch

/** A space the person can move an event into. */
data class ShareSpace(val id: String, val name: String)

/**
 * Moving the personal event of a Podrobnosti sheet into a space: the spaces the person may write to, the projects of
 * the one being picked, and the request, which goes out after the edits of the sheet before it ([writes]) and is not
 * sent when one of them failed. A failed read of either keeps what the sheet shows. [changed] runs whenever
 * what the flow holds may have changed; [answered] runs once a request ended, with the event the space holds when the
 * move succeeded and `null` otherwise, and [failed] with the reason when the request failed for no reason the person
 * can read.
 */
internal class ItemShareFlow(
    private val sharing: EventSharing,
    private val writes: ItemDetailsWrites,
    private val eventId: () -> String,
    private val changed: () -> Unit,
    private val answered: (SharedEvent?) -> Unit,
    private val failed: (FailureKind) -> Unit,
) {
    var spaces: List<ShareSpace> = emptyList()
        private set

    var projectsSpaceId: String? = null
        private set

    var projects: List<ProjectRef> = emptyList()
        private set

    var projectsPhase = ChoicesPhase.IDLE
        private set

    var saving = false
        private set

    var refusal: EventShareRefusal? = null
        private set

    private var moved = false

    /** A share is running or has succeeded: the event is leaving the personal calendar, or has left it. */
    val leaving get() = saving || moved

    private val scope = writes.scope
    private var spacesLoaded = false
    private var spacesJob: Job? = null
    private var projectsJob: Job? = null

    /** Reads the spaces the person may write to, once. */
    fun loadSpaces() {
        if (spacesLoaded || spacesJob?.isActive == true) return
        spacesJob = scope.launch {
            val result = guarded { sharing.writableSpaces() }
            ensureActive()
            if (result is RepositoryResult.Content) {
                spacesLoaded = true
                spaces = result.value.map { ShareSpace(it.id, it.name) }
                changed()
            }
        }
    }

    /** Reads the projects of the space [spaceId], which the person picks one of. */
    fun loadProjects(spaceId: String) {
        projectsJob?.cancel()
        projectsSpaceId = spaceId
        projects = emptyList()
        projectsPhase = ChoicesPhase.LOADING
        changed()
        projectsJob = scope.launch {
            val result = guarded { sharing.projects(spaceId) }
            ensureActive()
            when (result) {
                is RepositoryResult.Content -> {
                    projects = result.value
                    projectsPhase = ChoicesPhase.READY
                }
                is RepositoryResult.Failure -> projectsPhase = ChoicesPhase.ERROR
            }
            changed()
        }
    }

    fun share(spaceId: String, projectId: String?, privateDetails: Boolean) {
        if (saving) return
        saving = true
        refusal = null
        changed()
        writes.afterEdits(
            send = {
                // The id is read here: an edit before this can store an occurrence or split its series.
                val result = guarded { sharing.share(eventId(), spaceId, projectId, privateDetails) }
                currentCoroutineContext().ensureActive()
                ended(result)
            },
            unsent = { ended(null) },
        )
    }

    /** The share ended with [result], or was not sent (`null`). */
    private fun ended(result: RepositoryResult<EventShareOutcome>?) {
        saving = false
        var shared: SharedEvent? = null
        when (result) {
            is RepositoryResult.Content -> when (val outcome = result.value) {
                is EventShareOutcome.Shared -> {
                    moved = true
                    shared = outcome.event
                }
                is EventShareOutcome.Refused -> refusal = outcome.refusal
            }
            is RepositoryResult.Failure -> failed(result.kind)
            null -> Unit
        }
        answered(shared)
        changed()
    }

    fun dismissRefusal() {
        refusal = null
        changed()
    }

    private suspend fun <T> guarded(call: suspend () -> RepositoryResult<T>): RepositoryResult<T> = try {
        call()
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (_: Exception) {
        RepositoryResult.Failure(FailureKind.UNAVAILABLE)
    }
}
