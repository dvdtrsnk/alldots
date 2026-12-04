package cz.alldots.app.sdk

import cz.alldots.app.presentation.InviteePickerViewModel
import cz.alldots.app.presentation.InviteeViewModelFactory

/** The picker of whom to invite to an event; [HomeSDK.invitees] hands it out. */
class InviteeSDK internal constructor(private val factory: InviteeViewModelFactory) {
    /** A new picker per call; [invitesByMail] is the event's `ItemAttendance.invitesByMail`. */
    fun pickerViewModel(invitesByMail: Boolean): InviteePickerViewModel =
        factory.inviteePickerViewModel(invitesByMail)
}
