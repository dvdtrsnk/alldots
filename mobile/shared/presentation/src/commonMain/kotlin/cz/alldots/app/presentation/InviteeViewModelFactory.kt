package cz.alldots.app.presentation

import cz.alldots.app.domain.MailboxRepository
import cz.alldots.app.domain.PeopleDirectory
import kotlin.experimental.ExperimentalObjCRefinement
import kotlin.native.HiddenFromObjC

/**
 * Creates the invitee picker of an event's Podrobnosti sheet for the SDK in the umbrella module. Hidden from
 * Objective-C and Swift so that the repositories it takes stay out of the exported native API.
 */
@OptIn(ExperimentalObjCRefinement::class)
@HiddenFromObjC
class InviteeViewModelFactory(private val people: PeopleDirectory, private val mailboxes: MailboxRepository) {
    /**
     * One new ViewModel per call; the caller owns it (see [ScreenViewModel]). [invitesByMail] is the event's
     * [ItemAttendance.invitesByMail].
     */
    fun inviteePickerViewModel(invitesByMail: Boolean): InviteePickerViewModel =
        InviteePickerViewModel(people, mailboxes, invitesByMail)
}
