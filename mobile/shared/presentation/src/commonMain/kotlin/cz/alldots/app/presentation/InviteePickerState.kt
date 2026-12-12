package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind

/** Whether the People search of the invitee picker runs: nothing typed, on its way, answered, or failed. */
enum class InviteeSearchPhase { IDLE, SEARCHING, READY, ERROR }

/**
 * What a row of the invitee picker offers: an e-mail address of a person ([PERSON_ADDRESS]), a typed address no person
 * found has ([NEW_ADDRESS]), or a person or a typed number without an address, who can only be sent a message
 * ([MESSAGE]).
 */
enum class InviteeRowKind { PERSON_ADDRESS, NEW_ADDRESS, MESSAGE }

/**
 * One row of the invitee picker. An address row has [address] and is [picked] while the person keeps it; a message row
 * has no address and [phone] is the number to send the message to, when one is known. [personId] is the People item the
 * row is about.
 */
data class InviteeRow(
    val kind: InviteeRowKind,
    val name: String?,
    val address: String?,
    val phone: String?,
    val personId: String?,
    val picked: Boolean,
)

/**
 * An invitee the person picked and has not confirmed yet. [savesToPeople] tells that confirming creates a person for
 * the address; [canChooseSave] that the person may turn that on or off (an address without a person, for an event that
 * does not invite by mail, where every invitee must be a person).
 */
data class PickedInvitee(
    val address: String,
    val name: String?,
    val personId: String?,
    val savesToPeople: Boolean,
    val canChooseSave: Boolean,
)

/** A mailbox an invitation by mail can be sent from. */
data class InviteMailbox(val id: String, val name: String, val address: String)

/**
 * The invitee picker. [rows] answer [query]; [picked] are kept across searches until confirmed. [mailboxes] are listed
 * when an event that invites by mail has several to send from, and [mailboxId] is the chosen one (the only one when
 * there is one). [saving] while the people to save are created; [notice] a failed save or mailbox read. [canConfirm]
 * once something is picked, a needed mailbox is chosen and nothing is being saved. [noMailbox] says that an event that
 * invites by mail cannot be confirmed because the person has no mailbox with an address to send from.
 */
data class InviteePickerState(
    val query: String = "",
    val phase: InviteeSearchPhase = InviteeSearchPhase.IDLE,
    val failure: FailureKind? = null,
    val rows: List<InviteeRow> = emptyList(),
    val picked: List<PickedInvitee> = emptyList(),
    val mailboxes: List<InviteMailbox> = emptyList(),
    val mailboxId: String? = null,
    val saving: Boolean = false,
    val notice: FailureKind? = null,
    val canConfirm: Boolean = false,
    val noMailbox: Boolean = false,
)

sealed interface InviteePickerAction {
    /** Searches People for [text]: a name, an e-mail address or a phone number. */
    data class Search(val text: String) : InviteePickerAction

    /** Searches again after a failed search. */
    data object Retry : InviteePickerAction

    /** Picks the address row with [address]; picking it again unpicks it. */
    data class Toggle(val address: String) : InviteePickerAction

    data class SetSaveToPeople(val address: String, val save: Boolean) : InviteePickerAction

    data class SelectMailbox(val mailboxId: String) : InviteePickerAction

    /** Saves the people to save, then hands the picked invitees over. */
    data object Confirm : InviteePickerAction

    data object DismissNotice : InviteePickerAction
}

sealed interface InviteePickerEffect {
    /** The person confirmed [invitees], to be sent from [mailboxId] by an event that invites by mail. */
    data class Confirmed(val invitees: List<Invitee>, val mailboxId: String?) : InviteePickerEffect
}
