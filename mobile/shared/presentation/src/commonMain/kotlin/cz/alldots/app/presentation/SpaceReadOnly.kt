package cz.alldots.app.presentation

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import cz.alldots.app.domain.CollectionDatabase
import cz.alldots.app.domain.CollectionItem
import cz.alldots.app.domain.CollectionProperty
import cz.alldots.app.domain.SpaceAccess
import cz.alldots.app.domain.canWrite
import cz.alldots.app.domain.takesFromViewer
import cz.alldots.app.domain.takesNewParent
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.merge
import kotlinx.coroutines.launch

/**
 * Follows what the member may do in the space of [access] for as long as the screen lives: [changed] runs with whether
 * they can only read, once the role is read and again whenever a refused write ends their right to write. A screen
 * outside a space passes `null` and follows nothing.
 */
internal fun ViewModel.followReadOnly(access: SpaceAccess?, changed: (Boolean) -> Unit) {
    if (access == null) return
    viewModelScope.launch {
        access.refresh()
        access.readOnly.collect { changed(it) }
    }
}

/**
 * Follows the member's role in the space of [access] for as long as the screen lives, for a screen that shows the owner
 * more than the others: [changed] runs whenever [SpaceAccess.readOnly] or [SpaceAccess.owner] did, and a request
 * the server refused because it is the owner's reads the role from the server. The screen itself reads the role before
 * it asks for anything. A screen outside a space passes `null` and follows nothing.
 */
internal fun ViewModel.followRole(access: SpaceAccess?, changed: () -> Unit) {
    if (access == null) return
    viewModelScope.launch { merge(access.readOnly, access.owner).collect { changed() } }
    // The first value counts the refusals before this screen.
    viewModelScope.launch { access.ownerRefusals.drop(1).collect { access.refreshFromServer() } }
}

/**
 * Whether a collection [screen] drops this action: it is closed, or the member can only read and the action writes or
 * moves an item between sections, unless it places [row], a project of a shared one: its area, and at its root its
 * parent, are the member's own. A table still takes the member's own values, which [CollectionTableFlow] tells from
 * the others.
 */
internal fun CollectionAction.ignoredBy(
    screen: ScreenViewModel<*, *, *>,
    readOnly: Boolean,
    row: CollectionItem? = null,
): Boolean = screen.isClosed || (readOnly && !allowedWhenReadOnly() && !placesShared(row))

/**
 * Whether this action places [row], a project of a shared one the person only reads: its area, and at its root its
 * parent, are the person's own.
 */
private fun CollectionAction.placesShared(row: CollectionItem?): Boolean {
    if (row?.readOnly != true) return false
    val reparents = this is CollectionAction.Tree.Move ||
        this is CollectionAction.Tree.ClearParent ||
        this is CollectionAction.Tree.OpenMovePicker
    return this is CollectionAction.MoveToSection || (reparents && row.takesNewParent)
}

/** The item whose place this action changes, or offers to change. */
internal val CollectionAction.placedItemId: String?
    get() = (this as? CollectionAction.MoveToSection)?.itemId
        ?: (this as? CollectionAction.Tree.Move)?.projectId
        ?: (this as? CollectionAction.Tree.ClearParent)?.projectId
        ?: (this as? CollectionAction.Tree.OpenMovePicker)?.projectId

/** Whether the person may write [property] of [this] on a screen that is [screenReadOnly]. */
internal fun CollectionItem.writableOn(
    database: CollectionDatabase,
    property: CollectionProperty,
    screenReadOnly: Boolean,
): Boolean = canWrite(property, (screenReadOnly || readOnly) && !takesFromViewer(database, property.key))

private fun CollectionAction.allowedWhenReadOnly(): Boolean = when (this) {
    is CollectionAction.Table.Delete, CollectionAction.Table.Subprojects.Close -> false
    is CollectionAction.Table -> true
    is CollectionAction.Tree.SearchMovePicker, CollectionAction.Tree.CloseMovePicker -> true
    CollectionAction.ConfirmMove, is CollectionAction.Write, is CollectionAction.SectionChange -> false
    CollectionAction.ConfirmBring,
    CollectionAction.LinkOnlyForMe,
    CollectionAction.DismissBring,
    -> true
    CollectionAction.Retry,
    CollectionAction.Refresh,
    is CollectionAction.Search,
    is CollectionAction.SelectQuickFilter,
    is CollectionAction.SelectSort,
    is CollectionAction.SelectLayout,
    CollectionAction.LoadMore,
    is CollectionAction.OpenItem,
    CollectionAction.DismissWriteFailure,
    CollectionAction.DismissMove,
    is CollectionAction.Filter,
    -> true
}

/** Whether a sheet [screen] drops this action: it is closed, or the member can only read and the action edits. */
internal fun ItemDetailsAction.ignoredBy(screen: ScreenViewModel<*, *, *>, readOnly: Boolean): Boolean =
    screen.isClosed || (readOnly && !allowedWhenReadOnly())

/**
 * What a member who can only read may still do: look, answer an invitation, set their own reminder, alarm, alert,
 * travel time, answer and private note, track a repeating task as their habit, and end the question about a series
 * that was asked before.
 */
private fun ItemDetailsAction.allowedWhenReadOnly(): Boolean = when (this) {
    ItemDetailsAction.Retry, ItemDetailsAction.DismissNotice, ItemDetailsAction.LoadChoices,
    is ItemDetailsAction.SearchProjects, is ItemDetailsAction.SearchOwnPeople,
    is ItemDetailsAction.OpenPerson,
    ItemDetailsAction.DismissMove,
    ItemDetailsAction.LoadSubtasks,
    is ItemDetailsAction.AnswerAttendance,
    is ItemDetailsAction.SetReminder,
    is ItemDetailsAction.SetAlert,
    is ItemDetailsAction.SetTravel,
    is ItemDetailsAction.SetResponse,
    is ItemDetailsAction.SetPrivateNote,
    is ItemDetailsAction.SetInMyDay,
    is ItemDetailsAction.SetHabit,
    is ItemDetailsAction.ApplyScope,
    ItemDetailsAction.CancelScope,
    -> true
    ItemDetailsAction.Delete, ItemDetailsAction.DeleteFollowing,
    is ItemDetailsAction.Invite,
    is ItemDetailsAction.RemoveAttendee,
    is ItemDetailsAction.LoadShareProjects,
    is ItemDetailsAction.ShareToSpace,
    ItemDetailsAction.DismissShareRefusal,
    is ItemDetailsAction.AcceptMerge,
    is ItemDetailsAction.DismissMerge,
    ItemDetailsAction.DismissMergeRefusal, ItemDetailsAction.ConfirmMove, ItemDetailsAction.ConfirmBring,
    ItemDetailsAction.LinkOnlyForMe, ItemDetailsAction.DismissBring,
    is ItemDetailsAction.SetTitle,
    ItemDetailsAction.ToggleDone,
    ItemDetailsAction.Skip,
    is ItemDetailsAction.SetDescription,
    is ItemDetailsAction.SetPlace,
    is ItemDetailsAction.SetFlagged,
    is ItemDetailsAction.SetDate,
    is ItemDetailsAction.SetStart,
    is ItemDetailsAction.SetEnd,
    is ItemDetailsAction.SetTimed,
    is ItemDetailsAction.SetEnded,
    is ItemDetailsAction.SetTimeFrom,
    is ItemDetailsAction.SetTimeTo,
    is ItemDetailsAction.SetAllDay,
    is ItemDetailsAction.SetRepeat,
    is ItemDetailsAction.SetRepeatRule,
    ItemDetailsAction.SkipOccurrence,
    is ItemDetailsAction.SetSeriesEnd,
    is ItemDetailsAction.SelectProject,
    is ItemDetailsAction.TogglePerson,
    is ItemDetailsAction.RemoveFile,
    is ItemDetailsAction.SetUrl,
    is ItemDetailsAction.SelectCalendar,
    is ItemDetailsAction.AddSubtask,
    is ItemDetailsAction.ToggleSubtask,
    is ItemDetailsAction.SetAssignees,
    is ItemDetailsAction.Unlink,
    is ItemDetailsAction.Relink,
    -> false
}

/**
 * Whether this action changes what the calendar of an event holds: its name, days, times, place, description, link,
 * repetition, calendar, guests or whether it is in the trash.
 */
internal fun ItemDetailsAction.changesCalendar(): Boolean = when (this) {
    ItemDetailsAction.Delete, ItemDetailsAction.DeleteFollowing, is ItemDetailsAction.Invite,
    is ItemDetailsAction.RemoveAttendee, is ItemDetailsAction.SetTitle, is ItemDetailsAction.SetDescription,
    is ItemDetailsAction.SetPlace, is ItemDetailsAction.SetUrl, is ItemDetailsAction.SetDate,
    is ItemDetailsAction.SetStart, is ItemDetailsAction.SetEnd, is ItemDetailsAction.SetTimed,
    is ItemDetailsAction.SetEnded, is ItemDetailsAction.SetTimeFrom, is ItemDetailsAction.SetTimeTo,
    is ItemDetailsAction.SetAllDay, is ItemDetailsAction.SetRepeat, is ItemDetailsAction.SetRepeatRule,
    ItemDetailsAction.SkipOccurrence, is ItemDetailsAction.SetSeriesEnd, is ItemDetailsAction.SelectCalendar,
    -> true
    ItemDetailsAction.Retry, ItemDetailsAction.DismissNotice, ItemDetailsAction.LoadChoices,
    is ItemDetailsAction.SearchProjects, is ItemDetailsAction.SearchOwnPeople,
    is ItemDetailsAction.OpenPerson, ItemDetailsAction.DismissMove,
    ItemDetailsAction.LoadSubtasks, is ItemDetailsAction.AnswerAttendance, is ItemDetailsAction.SetReminder,
    is ItemDetailsAction.SetAlert, is ItemDetailsAction.SetTravel, is ItemDetailsAction.SetResponse,
    is ItemDetailsAction.SetPrivateNote, is ItemDetailsAction.SetInMyDay, is ItemDetailsAction.ApplyScope,
    ItemDetailsAction.CancelScope, is ItemDetailsAction.LoadShareProjects, is ItemDetailsAction.ShareToSpace,
    ItemDetailsAction.DismissShareRefusal, is ItemDetailsAction.AcceptMerge, is ItemDetailsAction.DismissMerge,
    ItemDetailsAction.DismissMergeRefusal, ItemDetailsAction.ConfirmMove, ItemDetailsAction.ConfirmBring,
    ItemDetailsAction.LinkOnlyForMe, ItemDetailsAction.DismissBring, is ItemDetailsAction.SetHabit,
    ItemDetailsAction.ToggleDone, ItemDetailsAction.Skip, is ItemDetailsAction.SetFlagged,
    is ItemDetailsAction.SelectProject, is ItemDetailsAction.TogglePerson, is ItemDetailsAction.RemoveFile,
    is ItemDetailsAction.AddSubtask, is ItemDetailsAction.ToggleSubtask, is ItemDetailsAction.SetAssignees,
    is ItemDetailsAction.Unlink, is ItemDetailsAction.Relink,
    -> false
}
