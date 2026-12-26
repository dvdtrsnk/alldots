package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.CopyPreview
import cz.alldots.app.domain.ItemAddress
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SharedCopiesRepository
import cz.alldots.app.domain.Tenant
import cz.alldots.app.domain.spaceId
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch

/**
 * One item of the person's own, [itemId], chosen for something of the space [spaceId]. A health record is shown at the
 * project [projectId]; a person or company comes into the root of the shared project, which the flow finds. [link]
 * links the copy made, [onlyForMe] writes the person's own link and is `null` where there is none, and [finished] runs
 * when the question ends, however it ends.
 */
internal class BringRequest(
    val itemId: String,
    val name: String,
    val kind: BringKind,
    val spaceId: String,
    val projectId: String? = null,
    val link: suspend (ItemAddress) -> RepositoryResult<Any?> = { RepositoryResult.Content(Unit) },
    val onlyForMe: (suspend () -> RepositoryResult<Any?>)? = null,
    val finished: () -> Unit = {},
)

/**
 * The question before the person's own item goes into a shared project, held once for every screen that asks it
 * ([show]). Nothing waits and nothing is linked until the person says so; a copy that was made while its link failed
 * is linked by the next confirmation, not made again. A person who only reads the project has their own link only, so
 * they are not asked.
 */
internal class BringCopyFlow(
    private val scope: CoroutineScope,
    private val choices: ProjectChoices,
    private val copies: SharedCopiesRepository,
    private val show: (BringQuestion?) -> Unit,
    private val failed: (FailureKind?) -> Unit,
) {
    private var request: BringRequest? = null
    private var question: BringQuestion? = null
    private var projectId: String? = null
    private var made: ItemAddress? = null
    private var job: Job? = null

    private val busy get() = question?.phase == BringPhase.BRINGING

    fun ask(asked: BringRequest) {
        if (busy) return
        job?.cancel()
        set(null)
        request = asked
        made = null
        job = scope.launch {
            val found = found(asked.spaceId, asked.projectId)
            ensureActive()
            val onlyForMe = asked.onlyForMe
            if (found?.readOnly == true && onlyForMe != null) return@launch write(onlyForMe)
            projectId = asked.projectId ?: found?.id
            val preview = projectId?.let { project -> answer { copies.preview(project, asked.itemId) } }
            ensureActive()
            when (preview) {
                null -> end(FailureKind.NOT_FOUND)
                is Answer.Rejected -> end(preview.kind)
                is Answer.Done -> set(preview.value.toQuestion(asked))
            }
        }
    }

    /** The project [projectId] of the space, or the root of its shared project without one. */
    private suspend fun found(spaceId: String, projectId: String?) =
        (answer { choices.catalog.projectTree() } as? Answer.Done)?.value?.let { tree ->
            if (projectId != null) {
                tree.node(projectId)
            } else {
                tree.ids.mapNotNull(tree::node).firstOrNull { it.tenant == Tenant.Space(spaceId) && it.shared }
            }
        }

    fun confirm() {
        val asked = request
        val shown = question
        val project = projectId
        if (asked == null || shown == null) return
        if (project == null || busy) return
        set(shown.copy(phase = BringPhase.BRINGING))
        job = scope.launch {
            val address = made ?: when (val brought = answer { copies.bring(project, asked.itemId) }) {
                is Answer.Done -> brought.value
                is Answer.Rejected -> return@launch again(brought.kind)
            }
            ensureActive()
            made = address
            when (val linked = answer { asked.link(address) }) {
                is Answer.Done -> end(null)
                is Answer.Rejected -> again(linked.kind)
            }
        }
    }

    fun onlyForMe() {
        val asked = request?.onlyForMe ?: return
        if (question == null || busy) return
        set(null)
        job = scope.launch { write(asked) }
    }

    fun dismiss() {
        if (busy || request == null) return
        job?.cancel()
        end(null)
    }

    private suspend fun write(link: suspend () -> RepositoryResult<Any?>) {
        end((answer(link) as? Answer.Rejected)?.kind)
    }

    private fun again(kind: FailureKind?) {
        set(question?.copy(phase = BringPhase.FAILED))
        failed(kind)
    }

    private fun end(failure: FailureKind?) {
        val asked = request ?: return
        request = null
        set(null)
        failure?.let(failed)
        asked.finished()
    }

    private fun set(next: BringQuestion?) {
        question = next
        show(next)
    }

    private fun CopyPreview.toQuestion(asked: BringRequest) =
        BringQuestion(asked.name, asked.kind, hasNotes, companies, files, BringPhase.ASKING)
}

/** The flow of a screen that was given the copies, `null` for one that brings nothing anywhere. */
internal fun bringFlow(
    scope: CoroutineScope,
    choices: ProjectChoices?,
    show: (BringQuestion?) -> Unit,
    failed: (FailureKind?) -> Unit,
): BringCopyFlow? = choices?.copies?.let { BringCopyFlow(scope, choices, it, show, failed) }
