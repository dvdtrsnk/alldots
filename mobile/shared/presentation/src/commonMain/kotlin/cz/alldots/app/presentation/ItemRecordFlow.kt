package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.CollectionReads
import cz.alldots.app.domain.FieldValue
import cz.alldots.app.domain.ItemAddress
import cz.alldots.app.domain.ItemDetail
import cz.alldots.app.domain.RECORD_TASKS_KEY
import cz.alldots.app.domain.SharedCopiesRepository
import cz.alldots.app.domain.Tenant
import cz.alldots.app.domain.spaceId
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch

/** The relation of a health record to the projects it belongs to, and the other side of it on a project. */
private const val RECORD_PROJECTS_KEY = "projects"

/**
 * What the page of an item does with health records that a shared project shows: a copy takes no change but the link
 * to a task and, for those who may, its removal from the project; the removal of a shown record from a project asks
 * first and is never queued; and the person's own record opens as the original.
 */
internal class ItemRecordFlow(
    private val host: FlowHost<ItemState, ItemEffect>,
    private val copies: SharedCopiesRepository?,
    private val reads: CollectionReads,
    private val itemId: String,
    private val changed: () -> Unit,
    private val detail: () -> ItemDetail?,
) {
    private var pending: Removal? = null
    private var job: Job? = null

    private class Removal(
        val tenant: Tenant,
        val spaceId: String,
        val itemId: String,
        val propertyKey: String,
        val targetId: String,
        val recordId: String,
    )

    /** Whether [action] would change a copy of a health record, which the page of one does not do. */
    fun locks(action: ItemAction, readOnly: Boolean, pickerKey: String?): Boolean {
        val record = detail()?.item?.sharedRecord ?: return false
        return when (action) {
            is ItemAction.Edit.RemoveTarget -> !(
                (action.propertyKey == RECORD_TASKS_KEY && !readOnly) ||
                    (action.propertyKey == RECORD_PROJECTS_KEY && record.canRemove)
                )
            is ItemAction.Edit.AddTarget -> action.propertyKey != RECORD_TASKS_KEY || readOnly
            is ItemAction.Picker.Open -> action.propertyKey != RECORD_TASKS_KEY || readOnly
            is ItemAction.Picker -> pickerKey != RECORD_TASKS_KEY
            is ItemAction.Edit, is ItemAction.Deletion, is ItemAction.Project, is ItemAction.Page.Save -> true
            else -> false
        }
    }

    /**
     * Removes [targetId] from the relation [key], asking first when that takes a shown record out of a project; any
     * other removal is [write]'s.
     */
    fun remove(key: String, targetId: String, write: () -> Unit) {
        val current = detail() ?: return
        val source = copies
        if (source == null) {
            write()
        } else {
            removeFrom(current, source, key, targetId, write)
        }
    }

    private fun removeFrom(
        current: ItemDetail,
        source: SharedCopiesRepository,
        key: String,
        targetId: String,
        write: () -> Unit,
    ) {
        val tenant = current.item.tenant
        val spaceId = tenant.spaceId
        val target = (current.item.values[key] as? FieldValue.Targets)?.targets?.firstOrNull { it.id == targetId }
        val record = current.item.sharedRecord
        when {
            record != null && key == RECORD_PROJECTS_KEY && spaceId != null ->
                ask(Removal(tenant, spaceId, itemId, key, targetId, itemId), target?.title.orEmpty(), !record.mine)
            spaceId != null && key == HEALTH_RECORDS -> askForShown(spaceId, key, targetId, write)
            current.database.key == HEALTH_RECORDS && key == RECORD_PROJECTS_KEY && spaceId == null -> {
                val projectSpace = target?.tenant?.spaceId ?: return write()
                job?.cancel()
                job = host.scope.launch {
                    val shown = source.spacesShowing(itemId)
                    ensureActive()
                    when {
                        // Removing a shown record takes it out for everybody, so it is not queued unasked.
                        shown == null -> failed(FailureKind.UNAVAILABLE)
                        projectSpace in shown -> ask(
                            Removal(tenant, projectSpace, itemId, key, targetId, itemId),
                            target.title,
                            others = false,
                        )
                        else -> write()
                    }
                }
            }
            else -> write()
        }
    }

    /**
     * A record removed on the page of a project of a space: a shown one asks first when the person may take it out,
     * and one they may not is left; a link of the person's own is removed as any other.
     */
    private fun askForShown(spaceId: String, key: String, targetId: String, write: () -> Unit) {
        val current = detail() ?: return
        job?.cancel()
        job = host.scope.launch {
            val read = answer { reads.item(targetId, emptyList()) }
            ensureActive()
            if (read is Answer.Rejected) return@launch failed(read.kind)
            val record = (read as Answer.Done).value.sharedRecord
            when {
                record == null -> write()
                record.canRemove -> ask(
                    Removal(current.item.tenant, spaceId, itemId, key, targetId, targetId),
                    host.state.header?.title.orEmpty(),
                    !record.mine,
                )
            }
        }
    }

    private fun failed(kind: FailureKind?) = host.update { it.copy(writeFailure = ItemWriteFailure(null, kind)) }

    private fun ask(removal: Removal, projectName: String, others: Boolean) {
        pending = removal
        host.update { it.copy(question = RecordTakeOut(projectName, others)) }
    }

    fun confirm() {
        val removal = pending ?: return
        val source = copies ?: return
        dismiss()
        job = host.scope.launch {
            val removed = answer {
                source.takeOut(
                    ItemAddress(removal.itemId, removal.tenant),
                    removal.spaceId,
                    removal.propertyKey,
                    removal.targetId,
                    removal.recordId,
                )
            }
            ensureActive()
            when (removed) {
                is Answer.Done -> changed()
                is Answer.Rejected -> failed(removed.kind)
            }
        }
    }

    fun dismiss() {
        pending = null
        host.update { it.copy(question = null) }
    }

    /** Opens the item [id]: the person's own record that a shared project shows opens as the original. */
    fun open(id: String, databaseKey: String?, tenant: Tenant, emit: (ItemEffect) -> Unit) {
        val source = copies
        if (source == null || databaseKey != HEALTH_RECORDS || tenant == Tenant.Personal) {
            return emit(ItemEffect.OpenItem(id, databaseKey, tenant.spaceId))
        }
        host.scope.launch {
            val original = source.originalRecord(id)
            ensureActive()
            val opened = original?.let { ItemEffect.OpenItem(it, databaseKey) }
            emit(opened ?: ItemEffect.OpenItem(id, databaseKey, tenant.spaceId))
        }
    }
}
