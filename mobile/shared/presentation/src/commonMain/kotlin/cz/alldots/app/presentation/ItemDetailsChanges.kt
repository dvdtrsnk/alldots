package cz.alldots.app.presentation

import cz.alldots.app.core.ItemKind
import cz.alldots.app.core.TaskRepeat
import cz.alldots.app.domain.EventSpanRules
import cz.alldots.app.domain.ItemChange
import cz.alldots.app.domain.Schedule
import cz.alldots.app.domain.ScheduleRules
import cz.alldots.app.domain.WorkItem
import cz.alldots.app.domain.singleLineTitle

/** What an edit of the Podrobnosti sheet asks the server to change; `null` for an edit that changes nothing. */
internal object ItemDetailsChanges {
    fun of(action: ItemDetailsAction, item: WorkItem): ItemChange? =
        field(action, item) ?: reminder(action, item) ?: event(action, item) ?: relation(action, item)
            ?: schedule(action, item)

    private fun field(action: ItemDetailsAction, item: WorkItem): ItemChange? = when (action) {
        is ItemDetailsAction.SetTitle ->
            singleLineTitle(action.title).takeIf { it.isNotEmpty() }?.let { ItemChange.Title(it) }
        ItemDetailsAction.ToggleDone -> ItemChange.Done(item.finishesOnTick)
        ItemDetailsAction.Skip -> ItemChange.WontDo
        is ItemDetailsAction.SetDescription -> ItemChange.Description(action.text)
        is ItemDetailsAction.SetPlace -> ItemChange.Place(action.text)
        is ItemDetailsAction.SetFlagged -> ItemChange.Flagged(action.flagged)
        is ItemDetailsAction.SetRepeat -> ItemChange.Repeat(action.repeat).takeIf { action.repeat != TaskRepeat.CUSTOM }
        is ItemDetailsAction.SetRepeatRule -> ItemChange.Repeat(TaskRepeat.CUSTOM, action.rule)
        ItemDetailsAction.SkipOccurrence ->
            ItemChange.SkipOccurrence.takeIf { item.canSkipOccurrence }
        is ItemDetailsAction.SetSeriesEnd -> seriesEnd(item, action.date)
        ItemDetailsAction.Retry, ItemDetailsAction.DismissNotice, ItemDetailsAction.LoadChoices,
        is ItemDetailsAction.SearchProjects,
        is ItemDetailsAction.SetReminder, is ItemDetailsAction.SetDate, is ItemDetailsAction.SetTimed,
        is ItemDetailsAction.SetEnded, is ItemDetailsAction.SetTimeFrom, is ItemDetailsAction.SetTimeTo,
        is ItemDetailsAction.SetAllDay, is ItemDetailsAction.ApplyScope, ItemDetailsAction.CancelScope,
        is ItemDetailsAction.SelectProject, is ItemDetailsAction.TogglePerson, is ItemDetailsAction.RemoveFile,
        is ItemDetailsAction.Unlink, is ItemDetailsAction.Relink, ItemDetailsAction.Delete,
        ItemDetailsAction.DeleteFollowing, is ItemDetailsAction.AnswerAttendance, is ItemDetailsAction.Invite,
        is ItemDetailsAction.RemoveAttendee, is ItemDetailsAction.OpenPerson, is ItemDetailsAction.SetHabit,
        ItemDetailsAction.LoadSubtasks, is ItemDetailsAction.AddSubtask, is ItemDetailsAction.ToggleSubtask,
        is ItemDetailsAction.SetStart, is ItemDetailsAction.SetEnd, is ItemDetailsAction.SetAlert,
        is ItemDetailsAction.SetTravel, is ItemDetailsAction.SetUrl, is ItemDetailsAction.SelectCalendar,
        -> null
    }

    /** Only a task with a day reminds; an event never does. */
    private fun reminder(action: ItemDetailsAction, item: WorkItem): ItemChange? =
        (action as? ItemDetailsAction.SetReminder)?.let { ItemChange.Reminder(it.reminder) }?.takeIf {
            item.kind == ItemKind.TASK && item.schedule.date != null && it.reminder != item.reminder
        }

    /** What only an event has; an alert, a travel time, a link or a calendar it has already changes nothing. */
    private fun event(action: ItemDetailsAction, item: WorkItem): ItemChange? = when {
        item.kind != ItemKind.EVENT -> null
        action is ItemDetailsAction.SetAlert ->
            ItemChange.Alert(action.minutes).takeIf { action.minutes != item.alertMinutes }
        action is ItemDetailsAction.SetTravel ->
            ItemChange.Travel(action.minutes).takeIf { action.minutes != item.travelMinutes }
        action is ItemDetailsAction.SetUrl ->
            action.url.trim().takeIf { it != item.url }?.let { ItemChange.Url(it) }
        action is ItemDetailsAction.SelectCalendar ->
            ItemChange.Calendar(action.calendarId).takeIf { action.calendarId != item.calendar?.id }
        else -> null
    }

    private fun relation(action: ItemDetailsAction, item: WorkItem): ItemChange? = when (action) {
        is ItemDetailsAction.SelectProject -> ItemChange.Project(action.projectId)
        is ItemDetailsAction.TogglePerson ->
            if (item.people.any { it.id == action.personId }) {
                ItemChange.RemovePerson(action.personId)
            } else {
                ItemChange.AddPerson(action.personId)
            }
        is ItemDetailsAction.RemoveFile -> ItemChange.RemoveFile(action.fileId)
        is ItemDetailsAction.Unlink -> ItemChange.Unlink(action.value)
        is ItemDetailsAction.Relink -> ItemChange.Relink(action.value)
        ItemDetailsAction.Retry, ItemDetailsAction.DismissNotice, ItemDetailsAction.LoadChoices,
        is ItemDetailsAction.SearchProjects,
        is ItemDetailsAction.SetTitle, ItemDetailsAction.ToggleDone, ItemDetailsAction.Skip,
        is ItemDetailsAction.SetDescription, is ItemDetailsAction.SetPlace, is ItemDetailsAction.SetFlagged,
        is ItemDetailsAction.SetReminder, is ItemDetailsAction.SetDate, is ItemDetailsAction.SetTimed,
        is ItemDetailsAction.SetEnded, is ItemDetailsAction.SetTimeFrom, is ItemDetailsAction.SetTimeTo,
        is ItemDetailsAction.SetAllDay, is ItemDetailsAction.SetRepeat, is ItemDetailsAction.SetRepeatRule,
        is ItemDetailsAction.SetSeriesEnd, is ItemDetailsAction.ApplyScope, ItemDetailsAction.CancelScope,
        ItemDetailsAction.SkipOccurrence, ItemDetailsAction.Delete, ItemDetailsAction.DeleteFollowing,
        is ItemDetailsAction.AnswerAttendance, is ItemDetailsAction.Invite, is ItemDetailsAction.RemoveAttendee,
        is ItemDetailsAction.OpenPerson, is ItemDetailsAction.SetHabit,
        ItemDetailsAction.LoadSubtasks, is ItemDetailsAction.AddSubtask, is ItemDetailsAction.ToggleSubtask,
        is ItemDetailsAction.SetStart, is ItemDetailsAction.SetEnd, is ItemDetailsAction.SetAlert,
        is ItemDetailsAction.SetTravel, is ItemDetailsAction.SetUrl, is ItemDetailsAction.SelectCalendar,
        -> null
    }

    private fun schedule(action: ItemDetailsAction, item: WorkItem): ItemChange? {
        val current = item.schedule
        val next = when (action) {
            is ItemDetailsAction.SetDate -> withDate(item, action.date)
            is ItemDetailsAction.SetTimed ->
                if (action.timed) ScheduleRules.withDefaultStart(current) else ScheduleRules.withTimeFrom(current, null)
            is ItemDetailsAction.SetEnded ->
                if (action.ended) ScheduleRules.withDefaultEnd(current) else ScheduleRules.withTimeTo(current, null)
            is ItemDetailsAction.SetTimeFrom -> ScheduleRules.withTimeFrom(current, action.time)
            is ItemDetailsAction.SetTimeTo -> ScheduleRules.withTimeTo(current, action.time)
            is ItemDetailsAction.SetAllDay ->
                ScheduleRules.withAllDay(current, action.allDay).takeIf { item.kind == ItemKind.EVENT }
            is ItemDetailsAction.SetStart ->
                EventSpanRules.withStart(current, action.date, action.time).takeIf { item.kind == ItemKind.EVENT }
            is ItemDetailsAction.SetEnd ->
                withEnd(current, action.date, action.time).takeIf { item.kind == ItemKind.EVENT }
            ItemDetailsAction.Retry, ItemDetailsAction.DismissNotice, ItemDetailsAction.LoadChoices,
            is ItemDetailsAction.SearchProjects,
            is ItemDetailsAction.SetTitle, ItemDetailsAction.ToggleDone, ItemDetailsAction.Skip,
            is ItemDetailsAction.SetDescription, is ItemDetailsAction.SetPlace, is ItemDetailsAction.SetFlagged,
            is ItemDetailsAction.SetReminder, is ItemDetailsAction.SetRepeat, is ItemDetailsAction.SetRepeatRule,
            is ItemDetailsAction.SetSeriesEnd, is ItemDetailsAction.ApplyScope, ItemDetailsAction.CancelScope,
            ItemDetailsAction.SkipOccurrence, is ItemDetailsAction.SelectProject, is ItemDetailsAction.TogglePerson,
            is ItemDetailsAction.RemoveFile, is ItemDetailsAction.Unlink, is ItemDetailsAction.Relink,
            ItemDetailsAction.Delete, ItemDetailsAction.DeleteFollowing, is ItemDetailsAction.AnswerAttendance,
            is ItemDetailsAction.Invite, is ItemDetailsAction.RemoveAttendee, is ItemDetailsAction.OpenPerson,
            is ItemDetailsAction.SetHabit, ItemDetailsAction.LoadSubtasks, is ItemDetailsAction.AddSubtask,
            is ItemDetailsAction.ToggleSubtask,
            is ItemDetailsAction.SetAlert, is ItemDetailsAction.SetTravel,
            is ItemDetailsAction.SetUrl, is ItemDetailsAction.SelectCalendar,
            -> null
        }
        return next?.takeIf { it != current }?.let { ItemChange.Reschedule(it) }
    }

    private fun withEnd(current: Schedule, date: String?, time: String?): Schedule? =
        if (date != null) {
            EventSpanRules.withEnd(current, date, time)
        } else {
            time?.let { EventSpanRules.withEndTime(current, it) }
        }

    /** A series ends no earlier than the occurrence shown, which would otherwise be gone. */
    private fun seriesEnd(item: WorkItem, date: String?): ItemChange? {
        val day = item.schedule.date
        val possible = item.seriesEventId != null && date != item.seriesEnd
        return ItemChange.SeriesEnd(date).takeIf { possible && (date == null || day == null || date >= day) }
    }

    /** An event always has a day, so only a task loses it. */
    private fun withDate(item: WorkItem, date: String?): Schedule? = when {
        date != null -> ScheduleRules.withDate(item.schedule, date)
        item.kind == ItemKind.TASK -> ScheduleRules.withDate(item.schedule, null)
        else -> null
    }
}

/** This event as it looks while the write of [change] is on its way. */
internal fun WorkItem.withEventChange(change: ItemChange.OfEvent): WorkItem = when (change) {
    is ItemChange.Alert -> copy(alertMinutes = change.minutes)
    is ItemChange.Travel -> copy(travelMinutes = change.minutes)
    is ItemChange.Url -> copy(url = change.text)
}
