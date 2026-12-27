package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.CollectionDatabase
import cz.alldots.app.domain.CollectionProperty
import cz.alldots.app.domain.CollectionWrites
import cz.alldots.app.domain.FindRelationTargets
import cz.alldots.app.domain.PropertyKind
import cz.alldots.app.domain.RelationTarget
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.ShownTarget
import cz.alldots.app.domain.holdsSeveral
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch

/**
 * Pointing a relation of the item at another item: a search over the target database, then the choice, which [chosen]
 * takes with the key of the relation. [target] writes a choice: it replaces the target of a single-valued relation and
 * is added to one that holds several ([holdsSeveral]). For a relation of a database a person created, whose nature is
 * not known, a refused replacement is added instead.
 */
internal class ItemPickerFlow(
    private val host: FlowHost<ItemState, ItemEffect>,
    private val find: FindRelationTargets,
    private val writes: CollectionWrites,
    private val itemId: String,
    private val database: () -> CollectionDatabase?,
    private val chosen: (ItemAction.Edit.AddTarget) -> Unit,
    /** The person's own targets of the property that a shared project has no copy of, found by the text. */
    private val own: suspend (CollectionProperty, String) -> RepositoryResult<List<RelationTarget>> = { _, _ ->
        RepositoryResult.Content(emptyList())
    },
) {
    private var property: CollectionProperty? = null
    private var job: Job? = null

    /** The targets the last search offered, which tell the tenant of the one chosen. */
    private var offered: List<RelationTarget> = emptyList()

    private var offeredOwn: List<RelationTarget> = emptyList()

    fun found(targetId: String): RelationTarget? = (offered + offeredOwn).firstOrNull { it.id == targetId }

    /** Whether [targetId] was offered as one of the person's own that the shared project has no copy of. */
    fun isOwn(targetId: String): Boolean = offeredOwn.any { it.id == targetId }

    fun handle(action: ItemAction.Picker) {
        when (action) {
            is ItemAction.Picker.Open -> database()?.property(action.propertyKey)?.let { open(it, "") }
            is ItemAction.Picker.Search -> property?.let { open(it, action.text) }
            is ItemAction.Picker.Choose -> choose(action.targetId)
            ItemAction.Picker.Close -> close()
        }
    }

    private fun open(target: CollectionProperty, text: String) {
        if (target.kind != PropertyKind.RELATION) return
        property = target
        job?.cancel()
        host.update {
            it.copy(picker = PickerView(target.key, target.name, true, null, it.picker?.candidates.orEmpty()))
        }
        job = host.scope.launch {
            val answered = answer { find(target, text) }
            val listed = answer { own(target, text) }
            ensureActive()
            if (answered is Answer.Done) offered = answered.value
            val mine = (listed as? Answer.Done)?.value.orEmpty()
            if (listed is Answer.Done) offeredOwn = mine
            host.update { state ->
                val picker = state.picker ?: return@update state
                val rejected = answered as? Answer.Rejected ?: listed as? Answer.Rejected
                if (rejected != null) {
                    return@update state.copy(picker = picker.copy(loading = false, failure = Failed(rejected.kind)))
                }
                when (answered) {
                    is Answer.Rejected -> state
                    is Answer.Done -> state.copy(
                        picker = picker.copy(
                            loading = false,
                            failure = null,
                            candidates = answered.value.map { it.toView() },
                            own = mine.map { it.toView() },
                        ),
                    )
                }
            }
        }
    }

    private fun choose(targetId: String) {
        val relation = property ?: return
        close()
        chosen(ItemAction.Edit.AddTarget(relation.key, targetId))
    }

    /** Points the relation [key] at [targetId], where the person saw the target [shown]. */
    suspend fun target(key: String, targetId: String, shown: ShownTarget?): RepositoryResult<Any?> {
        if (database()?.holdsSeveral(key) == true) return writes.link(itemId, key, targetId)
        val set = writes.setRelation(itemId, key, targetId, shown)
        val refused = set is RepositoryResult.Failure && set.kind == FailureKind.REJECTED
        return if (refused) writes.link(itemId, key, targetId) else set
    }

    private fun close() {
        job?.cancel()
        property = null
        host.update { it.copy(picker = null) }
    }
}
