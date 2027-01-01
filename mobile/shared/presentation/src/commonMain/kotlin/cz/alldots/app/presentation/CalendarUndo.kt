package cz.alldots.app.presentation

import cz.alldots.app.core.ItemKind
import cz.alldots.app.domain.CalendarEntry
import cz.alldots.app.domain.CalendarEntryKind
import cz.alldots.app.domain.CalendarRepository
import cz.alldots.app.domain.CalendarSchedule
import cz.alldots.app.domain.ItemChange
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.Schedule

/**
 * Stores the calendar's writes of one stored task or event in the undo center once the server has them. An occurrence
 * of a series and a trace stand for no item of their own, so their writes are not stored. A step is written by the
 * tenant that holds the item, so a schedule is stored as [calendar] says that tenant holds it.
 */
internal class CalendarUndo(private val undo: ItemUndo, private val calendar: CalendarRepository) {

    suspend fun rescheduled(before: CalendarEntry, schedule: CalendarSchedule) {
        val kind = before.itemKind() ?: return
        val back = ItemChange.Reschedule(calendar.storedSchedule(before, before.schedule).stored())
        val change = ItemChange.Reschedule(calendar.storedSchedule(before, schedule).stored())
        undo.record(
            UndoKind.MOVE_ITEM,
            undo = undo.change(kind, before.id, back, over = change),
            redo = undo.change(kind, before.id, change, over = back),
        )
    }

    suspend fun toggled(before: CalendarEntry) {
        if (before.kind != CalendarEntryKind.TASK || before.isSkipped) return
        val kind = before.itemKind() ?: return
        val back = ItemChange.Done(before.isDone)
        val change = ItemChange.Done(!before.isDone)
        undo.record(
            UndoKind.EDIT_ITEM,
            undo = undo.change(kind, before.id, back, over = change),
            redo = undo.change(kind, before.id, change, over = back),
        )
    }

    suspend fun deleted(before: CalendarEntry) {
        val kind = before.itemKind() ?: return
        undo.record(UndoKind.DELETE_ITEM, undo = undo.restore(before.id), redo = undo.delete(kind, before.id))
    }

    /** A new item that repeats is a series, which has no single write to take back. */
    suspend fun created(kind: NewItemKind, itemId: String, repeats: Boolean) {
        if (repeats) return
        val stored = if (kind == NewItemKind.EVENT) ItemKind.EVENT else ItemKind.TASK
        undo.record(UndoKind.ADD_ITEM, undo = undo.delete(stored, itemId), redo = undo.restore(itemId))
    }

    suspend fun duplicated(source: CalendarEntry, created: String) {
        val kind = source.itemKind() ?: return
        undo.record(UndoKind.ADD_ITEM, undo = undo.delete(kind, created), redo = undo.restore(created))
    }
}

private fun CalendarEntry.itemKind(): ItemKind? = when {
    seriesId != null -> null
    kind == CalendarEntryKind.EVENT -> ItemKind.EVENT
    kind == CalendarEntryKind.TASK -> ItemKind.TASK
    else -> null
}

private fun CalendarSchedule.stored(): Schedule =
    Schedule(date.toString(), timeFrom?.toString(), timeTo?.toString(), endDate?.toString())

/** The answer of a write, which [record] sees once the server has taken it. */
internal inline fun <T> RepositoryResult<T>.then(record: (T) -> Unit): RepositoryResult<T> {
    if (this is RepositoryResult.Content) record(value)
    return this
}
