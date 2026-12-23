package cz.alldots.app.presentation

/** An [InboxAction] of the choice where a card goes. */
sealed interface InboxDestinationAction : InboxAction

/** An [InboxAction] of the notice about what an approval created. */
sealed interface InboxResultAction : InboxAction

/** An [InboxAction] that gives a card another proposal. */
sealed interface InboxProposalAction : InboxAction

/** What the person does in the Inbox. A field action names its card and its field by their ids. */
sealed interface InboxAction {
    /** Loads the stack again after a failure, showing the wait. */
    data object Retry : InboxAction

    /** Reads the stack again in place (pull to refresh); the cards stay on screen. */
    data object Refresh : InboxAction

    data class SetText(val cardId: String, val key: String, val text: String) : InboxAction
    data class SetFlag(val cardId: String, val key: String, val on: Boolean) : InboxAction
    data class SetDate(val cardId: String, val key: String, val date: String) : InboxAction
    data class SetTime(val cardId: String, val key: String, val time: String) : InboxAction

    /** Picks one choice of a select, a segmented control, a colour row or a list of choices; `null` is none. */
    data class Pick(val cardId: String, val key: String, val choiceId: String?) : InboxAction

    /** Adds the choice to, or removes it from, the selection of a multi-value field. */
    data class Toggle(val cardId: String, val key: String, val choiceId: String) : InboxAction

    /** Opens the picker of a field over its card; items are asked for when the field has not got them yet. */
    data class OpenPicker(val cardId: String, val key: String) : InboxAction

    data object ClosePicker : InboxAction

    /** Opens the choice of where a card goes: the personal tenant, or a project of a space the person owns. */
    data class OpenDestinations(val cardId: String) : InboxDestinationAction

    /**
     * Picks a space of the open choice, whose projects are then read, also again after a failure; `null` sends the card
     * to the personal tenant and closes the choice.
     */
    data class PickSpace(val spaceId: String?) : InboxDestinationAction

    /** Sends the card into the project [projectId] of the picked space and closes the choice. */
    data class PickProject(val projectId: String) : InboxDestinationAction

    data object CloseDestinations : InboxDestinationAction

    /** The secret typed for the card (the key of an MCP server); it is sent with the approval and nowhere else. */
    data class SetSecret(val cardId: String, val text: String) : InboxAction

    /** Approves the top card: confirms its proposal, approves a request of Semp, or prepares a clarified capture. */
    data object Approve : InboxAction

    /** Discards the top card without writing anything. */
    data object Reject : InboxAction

    /**
     * Decides the card [cardId] wherever it is in the stack, for a screen that lists the cards beside the one shown:
     * as [Approve] when [approve] is `true`, as [Reject] otherwise.
     */
    data class Decide(val cardId: String, val approve: Boolean) : InboxAction

    /** The person looks at the card [cardId], so the items its fields offer are asked for as those of the top cards. */
    data class Show(val cardId: String) : InboxAction

    /** Returns the last decided card to the stack; a decided request of Semp cannot be taken back. */
    data object Undo : InboxAction

    /** Returns the card to the last proposal of Semp. */
    data class Reset(val cardId: String) : InboxProposalAction

    /** Asks Semp to compute the card again. */
    data class Recompute(val cardId: String) : InboxProposalAction

    /**
     * Asks what the approval of [cardId], the last decision, created, for a screen that can wait for it: the device
     * takes an approval at once, before the server has made anything. The answer comes as [InboxState.result].
     */
    data class FindResult(val cardId: String) : InboxResultAction

    /** Opens the item the last decision created. */
    data object OpenResult : InboxResultAction

    data object DismissResult : InboxResultAction
    data object DismissProblem : InboxAction
    data object DismissKept : InboxAction

    /** Makes the attachment [attachmentId] of the card's source ready to preview, in [InboxState.attachment]. */
    data class OpenAttachment(val cardId: String, val attachmentId: String) : InboxAction

    /** Ends the preview of an attachment, or its failure, and stops one being opened. */
    data object CloseAttachment : InboxAction
}
