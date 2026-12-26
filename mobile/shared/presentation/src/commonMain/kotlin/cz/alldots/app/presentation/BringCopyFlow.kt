package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.CopyPreview
import cz.alldots.app.domain.ItemAddress
import cz.alldots.app.domain.ProjectNode
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SharedCopiesRepository
import cz.alldots.app.domain.Tenant
import cz.alldots.app.domain.linksOwnOnly
import cz.alldots.app.domain.map
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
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
 *
 * A newer question ends the one that is still open. While a copy is brought the newer one waits for its turn, and a
 * write that is on its way is never cancelled.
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

    /** The read of what the open request would bring. */
    private var preview: Job? = null

    /** The request made while a copy was brought. */
    private var next: BringRequest? = null

    private val busy get() = question?.phase == BringPhase.BRINGING

    fun ask(asked: BringRequest) {
        if (busy) {
            next?.finished?.invoke()
            next = asked
            return
        }
        preview?.cancel()
        val replaced = request
        set(null)
        request = asked
        made = null
        replaced?.finished?.invoke()
        preview = scope.launch { read(asked) }
    }

    private suspend fun read(asked: BringRequest) {
        val found = found(asked.spaceId, asked.projectId)
        currentCoroutineContext().ensureActive()
        if (found is Answer.Rejected) return end(Failed(found.kind))
        val project = (found as Answer.Done).value
        val own = asked.onlyForMe
        if (own != null && linksOwnOnly(project?.readOnly == true, hasOwnLink = true)) return writeOwn(asked, own)
        projectId = asked.projectId ?: project?.id
        val answered = projectId?.let { id -> answer { copies.preview(id, asked.itemId) } }
        currentCoroutineContext().ensureActive()
        when (answered) {
            null -> end(Failed(FailureKind.NOT_FOUND))
            is Answer.Rejected -> end(Failed(answered.kind))
            is Answer.Done -> set(answered.value.toQuestion(asked))
        }
    }

    /** The project [projectId] of the space, or the root of its shared project without one. */
    private suspend fun found(spaceId: String, projectId: String?): Answer<ProjectNode?> =
        answer {
            choices.catalog.projectTree().map { tree ->
                if (projectId != null) {
                    tree.node(projectId)
                } else {
                    tree.ids.mapNotNull(tree::node).firstOrNull { it.tenant == Tenant.Space(spaceId) && it.shared }
                }
            }
        }

    fun confirm() {
        val asked = request
        val shown = question
        val project = projectId
        if (asked == null || shown == null) return
        if (project == null || busy) return
        set(shown.copy(phase = BringPhase.BRINGING))
        scope.launch {
            val address = made ?: when (val brought = answer { copies.bring(project, asked.itemId) }) {
                is Answer.Done -> brought.value
                is Answer.Rejected -> return@launch again(brought.kind)
            }
            ensureActive()
            made = address
            when (val linked = answer { asked.link(address) }) {
                is Answer.Done -> end(failure = null)
                is Answer.Rejected -> again(linked.kind)
            }
        }
    }

    fun onlyForMe() {
        val asked = request?.takeIf { question != null && !busy } ?: return
        asked.onlyForMe?.let { writeOwn(asked, it) }
    }

    fun dismiss() {
        if (busy || request == null) return
        preview?.cancel()
        end(failure = null)
    }

    /** Ends the question and writes the person's own link, which no later question cancels. */
    private fun writeOwn(asked: BringRequest, link: suspend () -> RepositoryResult<Any?>) {
        request = null
        set(null)
        scope.launch {
            (answer(link) as? Answer.Rejected)?.let { failed(it.kind) }
            asked.finished()
        }
    }

    private fun again(kind: FailureKind?) {
        set(question?.copy(phase = BringPhase.FAILED))
        failed(kind)
    }

    private fun end(failure: Failed?) {
        val asked = request ?: return
        request = null
        set(null)
        failure?.let { failed(it.kind) }
        asked.finished()
        next?.let {
            next = null
            ask(it)
        }
    }

    private fun set(next: BringQuestion?) {
        question = next
        show(next)
    }
}

/** The flow of a screen that was given the copies, `null` for one that brings nothing anywhere. */
internal fun bringFlow(
    scope: CoroutineScope,
    choices: ProjectChoices?,
    show: (BringQuestion?) -> Unit,
    failed: (FailureKind?) -> Unit,
): BringCopyFlow? = choices?.copies?.let { BringCopyFlow(scope, choices, it, show, failed) }

private fun CopyPreview.toQuestion(asked: BringRequest) =
    BringQuestion(asked.name, asked.kind, hasNotes, companies, files, BringPhase.ASKING)
