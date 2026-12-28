package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.CollectionReads
import cz.alldots.app.domain.FieldValue
import cz.alldots.app.domain.HEALTH_RECORDS_KEY
import cz.alldots.app.domain.ItemAddress
import cz.alldots.app.domain.ItemDetail
import cz.alldots.app.domain.RecordRemoval
import cz.alldots.app.domain.SharedCopiesRepository
import cz.alldots.app.domain.Tenant
import cz.alldots.app.domain.canAddTarget
import cz.alldots.app.domain.canRemoveTarget
import cz.alldots.app.domain.removalOf
import cz.alldots.app.domain.spaceId
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * What the page of an item does with health records that a shared project shows: a copy takes no change but the link
 * to a task and, for those who may, its removal from the project; the removal of a shown record from a project asks
 * first and is never queued; and the person's own record opens as the original.
 */
@Suppress("LongParameterList") // What of the screen the flow reads and tells.
internal class ItemRecordFlow(
    private val host: FlowHost<ItemState, ItemEffect>,
    private val copies: SharedCopiesRepository?,
    private val reads: CollectionReads,
    private val itemId: String,
    private val changed: () -> Unit,
    /** Holds the turn of the writes while what a removal needs to know is read, then runs the write it answers. */
    private val inTurn: (read: suspend () -> (() -> Unit)?) -> Unit,
    private val detail: () -> ItemDetail?,
) {
    /** The removals that wait for the person's confirmation, the first of which is asked about. */
    private val asked = mutableListOf<Removal>()

    private class Removal(
        val item: ItemAddress,
        val spaceId: String,
        val propertyKey: String,
        val targetId: String,
        val recordId: String,
        val question: RecordTakeOut,
    )

    /** Whether [action] would change a copy of a health record, which the page of one does not do. */
    fun locks(action: ItemAction, readOnly: Boolean, pickerKey: String?): Boolean {
        val item = detail()?.item?.takeIf { it.sharedRecord != null } ?: return false
        return when (action) {
            is ItemAction.Edit.RemoveTarget -> !item.canRemoveTarget(action.propertyKey, readOnly)
            is ItemAction.Edit.AddTarget -> !item.canAddTarget(action.propertyKey, readOnly)
            is ItemAction.Picker.Open -> !item.canAddTarget(action.propertyKey, readOnly)
            is ItemAction.Picker -> pickerKey == null || !item.canAddTarget(pickerKey, readOnly = false)
            is ItemAction.Edit, is ItemAction.Deletion, is ItemAction.Project, is ItemAction.Page.Save -> true
            ItemAction.ConfirmBring, ItemAction.LinkOnlyForMe, ItemAction.DismissBring, ItemAction.ConfirmTakeOut,
            ItemAction.DismissTakeOut, ItemAction.Retry, ItemAction.Refresh, ItemAction.DismissWriteFailure,
            ItemAction.ConfirmMove, ItemAction.DismissMove, ItemAction.Page.Reload, is ItemAction.Preview,
            is ItemAction.Navigate,
            -> false
        }
    }

    /**
     * Removes [targetId] from the relation [key], asking first when that takes a shown record out of a project; any
     * other removal is [write]'s.
     */
    fun remove(key: String, targetId: String, write: () -> Unit) {
        val current = detail()
        val source = copies
        if (current == null) return
        if (source == null) return write()
        val target = (current.item.values[key] as? FieldValue.Targets)?.targets?.firstOrNull { it.id == targetId }
        val name = target?.title.orEmpty()
        when (val removal = current.item.removalOf(current.database.key, key, target?.tenant)) {
            RecordRemoval.Plain -> write()
            is RecordRemoval.TakeOut -> ask(
                Removal(
                    ItemAddress(itemId, current.item.tenant), removal.spaceId, key, targetId, itemId,
                    RecordTakeOut(name, removal.others),
                ),
            )
            is RecordRemoval.ReadTarget -> askForShown(current, removal.spaceId, key, targetId, write)
            is RecordRemoval.IfShown -> inTurn {
                val shown = source.spacesShowing(itemId)
                currentCoroutineContext().ensureActive()
                when {
                    // Removing a shown record takes it out for everybody, so it is not queued unasked.
                    shown == null -> failed(FailureKind.UNAVAILABLE)
                    removal.spaceId in shown -> ask(
                        Removal(
                            ItemAddress(itemId, current.item.tenant), removal.spaceId, key, targetId, itemId,
                            RecordTakeOut(name, others = false),
                        ),
                    )
                    else -> return@inTurn write
                }
                null
            }
        }
    }

    /**
     * A record removed on the page of a project of a space: a shown one asks first when the person may take it out,
     * and one they may not is left; a link of the person's own is removed as any other.
     */
    private fun askForShown(current: ItemDetail, spaceId: String, key: String, targetId: String, write: () -> Unit) =
        inTurn {
            val read = answer { reads.item(targetId, emptyList()) }
            currentCoroutineContext().ensureActive()
            when (read) {
                is Answer.Rejected -> failed(read.kind)
                is Answer.Done -> {
                    val record = read.value.sharedRecord
                    when {
                        record == null -> return@inTurn write
                        record.canRemove -> ask(
                            Removal(
                                ItemAddress(itemId, current.item.tenant), spaceId, key, targetId, targetId,
                                RecordTakeOut(host.state.header?.title.orEmpty(), !record.mine),
                            ),
                        )
                    }
                }
            }
            null
        }

    private fun failed(kind: FailureKind?) = host.update { it.copy(writeFailure = ItemWriteFailure(null, kind)) }

    private fun ask(removal: Removal) {
        asked.removeAll { it.targetId == removal.targetId }
        asked.add(removal)
        showQuestion()
    }

    private fun showQuestion() = host.update { it.copy(question = asked.firstOrNull()?.question) }

    fun confirm() {
        val removal = asked.removeFirstOrNull() ?: return
        val source = copies ?: return
        showQuestion()
        // A confirmed take-out is a write on its way, which nothing later cancels.
        host.scope.launch(start = CoroutineStart.UNDISPATCHED) {
            val removed = withContext(NonCancellable) {
                answer {
                    source.takeOut(
                        removal.item,
                        removal.spaceId,
                        removal.propertyKey,
                        removal.targetId,
                        removal.recordId,
                    )
                }
            }
            ensureActive()
            when (removed) {
                is Answer.Done -> changed()
                is Answer.Rejected -> failed(removed.kind)
            }
        }
    }

    /** Leaves the record that is asked about where it is, or drops every question with [all], as the page is read anew. */
    fun dismiss(all: Boolean) {
        if (all) asked.clear() else asked.removeFirstOrNull()
        showQuestion()
    }

    /** Opens the item [id]: the person's own record that a shared project shows opens as the original. */
    fun open(id: String, databaseKey: String?, tenant: Tenant, emit: (ItemEffect) -> Unit) {
        val source = copies
        if (source == null || databaseKey != HEALTH_RECORDS_KEY || tenant == Tenant.Personal) {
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
