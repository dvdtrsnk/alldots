package cz.alldots.app.presentation

import cz.alldots.app.core.ProjectTreeRefusal
import cz.alldots.app.domain.CollectionItem
import cz.alldots.app.domain.CollectionProperty
import cz.alldots.app.domain.CollectionWrites
import cz.alldots.app.domain.MoveProject
import cz.alldots.app.domain.ProjectContext
import cz.alldots.app.domain.ProjectMoveOutcome
import cz.alldots.app.domain.nestedUnder
import cz.alldots.app.domain.takesNewParent
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch

/**
 * The projects of the all-projects page nested in its sections: which projects are open, the "Move under..." choice,
 * and putting a project under another. A move shows at once, with the project under its new parent and that parent
 * open, while its write waits, also offline, where the write waits in the queue and the device keeps showing it. It is
 * undone when the server refuses it, and the list is read again when it went through. A move of a project whose
 * earlier write is still running is ignored, and so is a move under a project the tree does not know. Every project
 * starts open, and a project that gains its first child is opened. A project is open or closed once, in every section
 * that shows it.
 */
internal class CollectionTreeFlow(
    private val host: FlowHost<CollectionState, CollectionEffect>,
    writes: CollectionWrites,
    private val loaded: () -> CollectionLoaded?,
    private val show: (CollectionLoaded) -> Unit,
    private val refresh: () -> Unit,
    private val writing: WritingItems,
    private val undo: CollectionUndo? = null,
    /** A newer move starts, so what was asked about an older one no longer holds. */
    private val superseded: () -> Unit = {},
    private val elsewhere: (CollectionItem, String, ProjectMoveOutcome) -> Unit = { _, _, _ -> },
) {
    private val moveProject = MoveProject(writes)
    private var expanded: Set<String> = emptySet()
    private var parents: Set<String> = emptySet()
    private var picker: Pair<String, String>? = null
    private var refusal: ProjectTreeRefusal? = null

    /** How many moves were started: only the newest one may still be asked about. */
    private var moves = 0

    /** Forgets what the person opened and closed: the next tree starts open again. */
    fun reset() {
        expanded = emptySet()
        parents = emptySet()
        picker = null
        refusal = null
    }

    /** What the screen keeps besides the sections for [now]: the choice and the refusal; `null` when [now] has no tree. */
    fun view(now: CollectionLoaded): ProjectTreeView? {
        val context = now.projects ?: return null
        val choosing = picker?.takeIf { (id, _) -> id in context.tree }
        return ProjectTreeView(
            picker = choosing?.let { (id, search) ->
                MovePicker(
                    projectId = id,
                    title = context.tree.node(id)?.title.orEmpty(),
                    canClearParent = context.tree.parentOf(id) != null,
                    search = search,
                    candidates = moveCandidates(context, id, search),
                )
            },
            refusal = refusal,
        )
    }

    /**
     * [sections] of [now] with their projects nested, the top-level ones by [status]; [sections] themselves when [now]
     * has no tree.
     */
    fun nest(
        now: CollectionLoaded,
        sections: List<CollectionSection>,
        status: CollectionProperty?,
    ): List<CollectionSection> {
        val context = now.projects ?: return sections
        val nowParents = context.tree.ids.filterTo(mutableSetOf()) { context.tree.childrenOf(it).isNotEmpty() }
        expanded = expanded + (nowParents - parents)
        parents = nowParents
        return nestSections(sections, now.opened.database, context, now.items, expanded, status)
    }

    fun handle(action: CollectionAction.Tree) {
        when (action) {
            is CollectionAction.Tree.ToggleExpanded -> {
                val open = action.projectId in expanded
                expanded = if (open) expanded - action.projectId else expanded + action.projectId
                reshow()
            }
            is CollectionAction.Tree.Move -> move(action.projectId, action.parentId)
            is CollectionAction.Tree.ClearParent -> move(action.projectId, null)
            is CollectionAction.Tree.OpenMovePicker -> {
                picker = action.projectId to ""
                reshow()
            }
            is CollectionAction.Tree.SearchMovePicker -> picker?.let { (id, _) ->
                picker = id to action.text
                reshow()
            }
            CollectionAction.Tree.CloseMovePicker -> {
                picker = null
                reshow()
            }
        }
    }

    /** Forgets the refused move the screen was showing. */
    fun dismissRefusal() {
        if (refusal != null) {
            refusal = null
            reshow()
        }
    }

    /**
     * Takes the project [id] out of its parent, the first half of dropping it on a section: it is shown at the top
     * level at once, and its clearing is written as the project's own write. Only when the server has that,
     * [afterwards] runs (the second half, which writes the section's value) and the list is read again, even if
     * [afterwards] does not end well. When the clearing is refused or fails, the parent is put back unless a newer read
     * replaced what was shown, the reason is shown as a move under a project shows it, nothing else is written and
     * [undone] runs. `false`, with nothing shown or started, when the project has no parent to leave.
     */
    fun leaveParent(id: String, afterwards: suspend () -> Unit, undone: () -> Unit): Boolean {
        val current = loaded()
        val context = current?.projects
        val item = context?.item(id)?.takeIf { context.tree.parentOf(id) != null }
        if (current == null || context == null || item == null) return false
        val cleared = item.nestedUnder(null)
        superseded()
        val own = ++moves
        show(current.withProjects(context.replacing(cleared)))
        writing.started(
            id,
            host.scope.launch {
                val answered = answer { moveProject(context.tree, id, null) }
                ensureActive()
                when (answered) {
                    is Answer.Done -> when (val outcome = answered.value) {
                        ProjectMoveOutcome.Moved -> {
                            undo?.moved(id, context.tree.parentOf(id), null)
                            afterwards()
                            refresh()
                        }
                        is ProjectMoveOutcome.Refused -> {
                            undo(id, item, cleared)
                            refusal = outcome.refusal
                            reshow()
                            undone()
                        }
                        is ProjectMoveOutcome.NeedsItemMove, is ProjectMoveOutcome.RefusedBySharing -> {
                            undo(id, item, cleared)
                            undone()
                            if (own == moves) elsewhere(item, context.tree.node(id)?.title.orEmpty(), outcome)
                        }
                    }
                    is Answer.Rejected -> {
                        undo(id, item, cleared)
                        host.update { it.copy(writeFailure = Failed(answered.kind)) }
                        undone()
                    }
                }
            },
        )
        return true
    }

    private fun reshow() {
        loaded()?.let(show)
    }

    @Suppress("ReturnCount") // Each early return is a case with nothing more to do.
    private fun move(projectId: String, parentId: String?) {
        val current = loaded()
        val context = current?.projects
        val item = context?.item(projectId)
        if (current == null || context == null || item == null) return
        // The parent of a project the person only reads is theirs at the root of a shared one.
        if (!item.takesNewParent) return
        if ((parentId != null && parentId !in context.tree) || writing.isWriting(projectId)) return
        picker = null
        refusal = null
        if (context.tree.parentOf(projectId) == parentId) reshow() else write(current, context, item, parentId)
    }

    /** Shows [item] under [parentId] at once and writes it, undoing what was shown when the write does not hold. */
    private fun write(current: CollectionLoaded, context: ProjectContext, item: CollectionItem, parentId: String?) {
        val projectId = item.id
        val moved = item.nestedUnder(parentId?.let(context.tree::node))
        superseded()
        val own = ++moves
        if (parentId != null) expanded = expanded + parentId
        show(current.withProjects(context.replacing(moved)))
        writing.started(
            projectId,
            host.scope.launch {
                val answered = answer { moveProject(context.tree, projectId, parentId) }
                ensureActive()
                when (answered) {
                    is Answer.Done -> when (val outcome = answered.value) {
                        ProjectMoveOutcome.Moved -> {
                            undo?.moved(projectId, context.tree.parentOf(projectId), parentId)
                            refresh()
                        }
                        is ProjectMoveOutcome.Refused -> {
                            undo(projectId, item, moved)
                            refusal = outcome.refusal
                            reshow()
                        }
                        is ProjectMoveOutcome.NeedsItemMove, is ProjectMoveOutcome.RefusedBySharing -> {
                            undo(projectId, item, moved)
                            if (own == moves) elsewhere(item, context.tree.node(projectId)?.title.orEmpty(), outcome)
                        }
                    }
                    is Answer.Rejected -> {
                        undo(projectId, item, moved)
                        host.update { it.copy(writeFailure = Failed(answered.kind)) }
                    }
                }
            },
        )
    }

    /** Puts the project back as it was, unless a newer read replaced what the move showed. */
    private fun undo(projectId: String, before: CollectionItem, moved: CollectionItem) {
        val current = loaded() ?: return
        val context = current.projects ?: return
        if (context.item(projectId) == moved) show(current.withProjects(context.replacing(before)))
    }
}
