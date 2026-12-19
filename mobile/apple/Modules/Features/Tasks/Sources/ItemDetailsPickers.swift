import CoreKit

/// The models of the pickers the Podrobnosti sheet opens, which the app makes: an event's invitees and a task's
/// assignees.
public struct ItemDetailsPickers {

    // MARK: - Properties
    /// The invitee picker of an event, from the event's `ItemAttendance.invitesByMail`.
    let invitees: @MainActor (Bool) -> any InviteePickerScreenModel
    /// The member picker of a task of a space, from the user ids assigned now.
    let members: @MainActor ([String]) -> any MemberPickerScreenModel

    // MARK: - Init
    public init(
        invitees: @escaping @MainActor (Bool) -> any InviteePickerScreenModel,
        members: @escaping @MainActor ([String]) -> any MemberPickerScreenModel
    ) {
        self.invitees = invitees
        self.members = members
    }
}
