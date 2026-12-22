package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.CollectionDatabase
import cz.alldots.app.domain.CollectionProperty
import cz.alldots.app.domain.CollectionWrites
import cz.alldots.app.domain.FindRelationTargets
import cz.alldots.app.domain.PropertyKind
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.holdsSeveral
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch

/**
 * Pointing a relation of the item at another item: a search over the target database, then the choice. A choice
 * replaces the target of a single-valued relation and is added to one that holds several ([holdsSeveral]). For a
 * relation of a database a person created, whose nature is not known, a refused replacement is added instead.
 */
internal class ItemPickerFlow(
    private val host: FlowHost<ItemState, ItemEffect>,
    private val find: FindRelationTargets,
    private val writes: CollectionWrites,
    private val itemId: String,
    private val database: () -> CollectionDatabase?,
    private val mutate: (String?, suspend () -> RepositoryResult<Any?>) -> Unit,
) {
    private var property: CollectionProperty? = null
    private var job: Job? = null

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
            ensureActive()
            host.update { state ->
                val picker = state.picker ?: return@update state
                when (answered) {
                    is Answer.Rejected ->
                        state.copy(picker = picker.copy(loading = false, failure = Failed(answered.kind)))
                    is Answer.Done -> state.copy(
                        picker = picker.copy(
                            loading = false,
                            failure = null,
                            candidates = answered.value.map {
                                TargetView(it.id, it.databaseKey, it.title, it.color, it.path)
                            },
                        ),
                    )
                }
            }
        }
    }

    private fun choose(targetId: String) {
        val chosen = property ?: return
        close()
        val holdsSeveral = database()?.holdsSeveral(chosen.key) == true
        mutate(chosen.key) {
            if (holdsSeveral) return@mutate writes.link(itemId, chosen.key, targetId)
            val set = writes.setRelation(itemId, chosen.key, targetId)
            if (set is RepositoryResult.Failure && set.kind == FailureKind.REJECTED) {
                writes.link(itemId, chosen.key, targetId)
            } else {
                set
            }
        }
    }

    private fun close() {
        job?.cancel()
        property = null
        host.update { it.copy(picker = null) }
    }
}
