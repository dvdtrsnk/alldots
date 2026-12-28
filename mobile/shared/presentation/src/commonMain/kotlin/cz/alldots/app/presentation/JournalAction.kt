package cz.alldots.app.presentation

sealed interface JournalAction {
    /** An action that selects a period. */
    sealed interface Move : JournalAction

    /** Reads the selected period again; a period already shown stays on screen until the answer replaces it. */
    data object Retry : JournalAction

    /** Shows the period of [kind] that starts on [start] (`YYYY-MM-DD`). */
    data class Select(val kind: JournalPeriodKind, val start: String) : Move

    /**
     * Shows the period whose page holds the page [ref]: the period itself, for a week the month that lists it and for a
     * quarter its year. A [ref] that names no period is ignored.
     */
    data class OpenPage(val ref: JournalPageRef) : Move

    data object GoToday : Move

    /**
     * Shows the period of the selected kind [steps] periods after the selected one (before it for a negative
     * [steps]), as a turn of the page does.
     */
    data class Turn(val steps: Int) : Move

    /**
     * Moves the windows of the time axis around [day] (`YYYY-MM-DD`), which the person dragged the axis to; the
     * selection and what the page shows stay as they are.
     */
    data class ShowAxisAround(val day: String) : JournalAction
    data class OpenEvent(val id: String) : JournalAction
    data object OpenInbox : JournalAction

    /** Opens what the processing of the Inbox entry [entryId] made; an entry without one is ignored. */
    data class OpenInboxTarget(val entryId: String) : JournalAction

    /** Makes the attachment [attachmentId] of the Inbox entry [entryId] ready for [JournalState.attachment]. */
    data class OpenAttachment(val entryId: String, val attachmentId: String) : JournalAction

    /** Ends the preview of an attachment, or its failure, and stops one being opened. */
    data object CloseAttachment : JournalAction
}

sealed interface JournalEffect {
    data class OpenEvent(val id: String, val spaceId: String? = null) : JournalEffect
    data object OpenInbox : JournalEffect

    /** Opens the item [itemId] of the database [databaseKey]. */
    data class OpenItem(val itemId: String, val databaseKey: String?, val spaceId: String? = null) : JournalEffect
}
