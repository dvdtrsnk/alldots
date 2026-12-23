package cz.alldots.app.presentation

/**
 * What a person does on the calendar; the gesture layer reports positions as raw minutes of the day. The actions
 * come in four groups, each handled apart: moving around, working on an item in place, changing the data beyond a
 * move, and opening other screens.
 */
sealed interface CalendarAction {
    /** Moving around the calendar and loading it. */
    sealed interface Navigation : CalendarAction {
        data object Retry : Navigation

        /** Reloads the window, for example when the app comes back to the front. */
        data object Refresh : Navigation

        /** Shows [zoom] around [day] (`YYYY-MM-DD`). */
        data class Show(val zoom: CalendarZoom, val day: String) : Navigation

        /** One step of the shown zoom: a day, a month or a year, forward for a positive [steps]. */
        data class Page(val steps: Int) : Navigation

        data object GoToday : Navigation
    }

    /** Taps, selection, dragging and finishing a task: what is done with an item in place. */
    sealed interface Gesture : CalendarAction {
        /** A tap on an item: it opens, unless another item is selected, in which case the tap only deselects. */
        data class Tap(val itemId: String) : Gesture

        /** A tap beside the items: it deselects. */
        data object TapBackground : Gesture

        /** A long press on an item selects it. */
        data class Select(val itemId: String) : Gesture

        /**
         * The checkbox of a task: on its own row it finishes or reopens the task; in an event ([inEventId]) it marks
         * the task done in that event, or reopens a task done there.
         */
        data class ToggleDone(val itemId: String, val inEventId: String? = null) : Gesture

        /**
         * A quick second tap on the checkbox of a task: on its own row, or in the event [inEventId] it sits in, the
         * task will not be done.
         */
        data class SkipTask(val itemId: String, val inEventId: String? = null) : Gesture

        /** A task's row dragged from the events it sits in onto the event [eventId]: it sits in that one only. */
        data class MoveToEvent(val itemId: String, val eventId: String) : Gesture

        /**
         * A task dragged out of the events it sits in and dropped on [day]; [rawStart] is where its top is, in
         * minutes, unless over the all-day row.
         */
        data class PullFromEvent(
            val itemId: String,
            val day: String,
            val rawStart: Int,
            val overAllDayRow: Boolean,
        ) : Gesture

        /** The item is dragged to [day]; [rawStart] is where its top is, in minutes, unless over the all-day row. */
        data class DragMove(
            val itemId: String,
            val day: String,
            val rawStart: Int,
            val overAllDayRow: Boolean,
            val overEventId: String?,
        ) : Gesture

        /** A handle dragged by a finger on its day, or an item or its edge by a pointer anywhere. */
        sealed interface EdgeOrPointerDrag : Gesture

        /**
         * The item is dragged to [day] with a pointer: it starts at [rawStart], or keeps its times without one, and
         * lasts as long as it did, past midnight and over days too.
         */
        data class DragToDay(val itemId: String, val day: String, val rawStart: Int?) : EdgeOrPointerDrag

        /**
         * An edge is dragged with a pointer to [rawMinutes] of [day], past midnight too; without [rawMinutes] by whole
         * days.
         */
        data class DragEdge(
            val itemId: String,
            val edge: CalendarEdge,
            val day: String,
            val rawMinutes: Int?,
        ) : EdgeOrPointerDrag

        /** A handle is dragged to [rawMinutes]. */
        data class DragResize(val itemId: String, val edge: CalendarEdge, val rawMinutes: Int) :
            EdgeOrPointerDrag

        /**
         * The finger lifted: [commit] writes the move, otherwise it is dropped. A move of a repeating event first asks
         * which occurrences it is for ([CalendarState.askingScope]).
         */
        data class EndDrag(val commit: Boolean) : Gesture

        /** The answer to [CalendarState.askingScope]: the move is written for [scope]. */
        data class ApplyScope(val scope: CalendarChangeScope) : Gesture

        /** The question of [CalendarState.askingScope] was cancelled: the event goes back to where it was. */
        data object CancelScope : Gesture

        /**
         * The night that starts on the evening [night] is moved (no [edge]: both times by [deltaMinutes]) or one of its
         * ends dragged ([CalendarEdge.START] the bedtime, [CalendarEdge.END] the wake time) by [deltaMinutes] from
         * where the night is.
         */
        data class SleepDrag(val night: String, val edge: CalendarEdge?, val deltaMinutes: Int) : Gesture

        /** The finger that moved a night lifted: [commit] writes the times of this night alone. */
        data class EndSleepDrag(val commit: Boolean) : Gesture

        /** The item is dropped on a day of the month view. */
        data class MoveToDay(val itemId: String, val day: String) : Gesture
    }

    /** The clipboard, copies and deletes. */
    sealed interface Edit : CalendarAction {
        data class Cut(val itemId: String) : Edit

        data class Copy(val itemId: String) : Edit

        data class Duplicate(val itemId: String) : Edit

        /** Pastes the clipboard on [day], at [rawStart] unless [allDay]. */
        data class Paste(val day: String, val rawStart: Int, val allDay: Boolean) : Edit

        /**
         * Pastes the clipboard on [day] at [rawStart], or at the times the item has without one; an event keeps its
         * length past midnight too.
         */
        data class PasteAt(val day: String, val rawStart: Int?) : Edit

        /** Makes a copy of the item as [PasteAt] would, and leaves the clipboard as it is. */
        data class CopyTo(val itemId: String, val day: String, val rawStart: Int?, val allDay: Boolean) : Edit

        /** Deletes the item at once, as the system Calendar does; the server keeps it restorable for 30 days. */
        data class Delete(val itemId: String) : Edit

        /** Deletes an occurrence of a repeating event and every later one, by ending its series before its day. */
        data class DeleteFollowing(val itemId: String) : Edit

        data object DismissProblem : Edit
    }

    /** Opening the screens the calendar does not show itself. */
    sealed interface Open : CalendarAction {
        data object Calendars : Open

        data object Invitations : Open

        /** A new item on [day], starting at [startMinutes] of the day when it is given. */
        data class NewItem(val day: String, val startMinutes: Int? = null) : Open

        data class Sleep(val night: String) : Open

        /** The calendar as a list from [day] (`YYYY-MM-DD`) on. */
        data class Agenda(val day: String) : Open
    }
}
