package cz.alldots.app.presentation

import cz.alldots.app.core.ProjectRef
import cz.alldots.app.domain.CatalogRepository
import cz.alldots.app.domain.ItemMoveRepository
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.Tenant
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch

/** What the project of a transcript of the tenant [from] is chosen with. */
internal class TranscriptProjects(val catalog: CatalogRepository, val moves: ItemMoveRepository, val from: Tenant)

/** The choice needs both; a screen without them shows the project and cannot change it. */
internal fun moveChoices(
    catalog: CatalogRepository?,
    moves: ItemMoveRepository?,
    from: Tenant = Tenant.Personal,
): TranscriptProjects? = if (catalog != null && moves != null) TranscriptProjects(catalog, moves, from) else null

/**
 * Gives the transcript [transcriptId] a project, of its own tenant or of another one: the picker lists the projects the
 * person may write to, and the move of the item does the rest, asking first when others would see it or stop seeing it.
 * [moved] runs once the transcript is in its new project.
 */
// Each parameter is an independent collaborator or value of the flow.
@Suppress("LongParameterList")
internal class TranscriptProjectFlow(
    private val host: FlowHost<TranscriptState, TranscriptEffect>,
    private val transcriptId: String,
    private val from: Tenant,
    private val catalog: CatalogRepository,
    moves: ItemMoveRepository,
    moved: () -> Unit,
) {
    private var listing: Job? = null

    /** What the open picker offers; each knows its tenant. */
    private var offered: List<ProjectRef> = emptyList()

    private val move = ItemMoveFlow(
        host.scope,
        moves,
        show = { view -> host.update { it.copy(move = view) } },
        moved = { _, _ -> moved() },
    )

    fun onAction(action: TranscriptAction.Project) {
        when (action) {
            TranscriptAction.Project.OpenPicker, TranscriptAction.Project.Retry -> list()
            is TranscriptAction.Project.Pick -> pick(action.projectId)
            TranscriptAction.Project.ClosePicker -> close()
            TranscriptAction.Project.ConfirmMove -> move.confirm()
            TranscriptAction.Project.DismissMove -> move.dismiss()
        }
    }

    private fun list() {
        listing?.cancel()
        host.update { it.copy(picker = TranscriptProjectPicker()) }
        listing = host.scope.launch {
            val result = guarded { catalog.projects() }
            currentCoroutineContext().ensureActive()
            val found = (result as? RepositoryResult.Content)?.value?.filterNot { it.readOnly }
            offered = found.orEmpty()
            host.update {
                if (it.picker == null) return@update it
                it.copy(
                    picker = if (found == null) {
                        TranscriptProjectPicker(phase = TranscriptProjectsPhase.ERROR)
                    } else {
                        TranscriptProjectPicker(found, TranscriptProjectsPhase.READY)
                    },
                )
            }
        }
    }

    private fun close() {
        listing?.cancel()
        host.update { it.copy(picker = null) }
    }

    private fun pick(projectId: String?) {
        val project = projectId?.let { id -> offered.firstOrNull { it.id == id } }
        val offeredChoice = projectId == null || project != null
        if (host.state.picker == null || !offeredChoice) return
        close()
        val current = host.state.project
        val unchanged = current != null && !current.inherited && current.id == projectId
        if (!unchanged) move.request(transcriptId, host.state.title, from, project)
    }
}
