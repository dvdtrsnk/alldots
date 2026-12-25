package cz.alldots.app.presentation

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import cz.alldots.app.domain.SpaceAccess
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
 * moves an item between sections. A table still takes the member's own values, which [CollectionTableFlow] tells from
 * the others.
 */
internal fun CollectionAction.ignoredBy(screen: ScreenViewModel<*, *, *>, readOnly: Boolean): Boolean =
    screen.isClosed || (readOnly && !allowedWhenReadOnly())

private fun CollectionAction.allowedWhenReadOnly(): Boolean = when (this) {
    is CollectionAction.Table.Delete, CollectionAction.Table.Subprojects.Close -> false
    is CollectionAction.Table -> true
    is CollectionAction.Write, is CollectionAction.SectionChange -> false
    CollectionAction.Retry,
    CollectionAction.Refresh,
    is CollectionAction.Search,
    is CollectionAction.SelectQuickFilter,
    is CollectionAction.SelectSort,
    is CollectionAction.SelectLayout,
    CollectionAction.LoadMore,
    is CollectionAction.OpenItem,
    CollectionAction.DismissWriteFailure,
    is CollectionAction.Filter,
    -> true
}

/** Whether a sheet [screen] drops this action: it is closed, or the member can only read and the action edits. */
internal fun ItemDetailsAction.ignoredBy(screen: ScreenViewModel<*, *, *>, readOnly: Boolean): Boolean =
    screen.isClosed || (readOnly && !allowedWhenReadOnly())

/**
 * What a member who can only read may still do: look, answer an invitation, set their own reminder, alarm, alert,
 * travel time, answer and private note, and end the question about a series that was asked before.
 */
private fun ItemDetailsAction.allowedWhenReadOnly(): Boolean = when (this) {
    ItemDetailsAction.Retry,
    ItemDetailsAction.DismissNotice,
    ItemDetailsAction.LoadChoices,
    is ItemDetailsAction.SearchProjects,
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
    is ItemDetailsAction.ApplyScope,
    ItemDetailsAction.CancelScope,
    -> true
    ItemDetailsAction.Delete,
    ItemDetailsAction.DeleteFollowing,
    is ItemDetailsAction.Invite,
    is ItemDetailsAction.RemoveAttendee,
    is ItemDetailsAction.LoadShareProjects,
    is ItemDetailsAction.ShareToSpace,
    ItemDetailsAction.DismissShareRefusal,
    is ItemDetailsAction.AcceptMerge,
    is ItemDetailsAction.DismissMerge,
    ItemDetailsAction.DismissMergeRefusal,
    ItemDetailsAction.ConfirmMove,
    is ItemDetailsAction.SetHabit,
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
