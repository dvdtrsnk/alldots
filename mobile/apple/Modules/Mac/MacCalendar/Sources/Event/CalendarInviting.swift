import CoreKit
import MacKit

/// Whom an event is about to invite. It belongs to the editor of the event and not to the popover that shows it: the
/// people are saved before they are invited, and closing the popover meanwhile must not leave them saved and uninvited.
@MainActor
final class CalendarInviting {

    // MARK: - Types
    typealias Store = ScreenStore<InviteePickerState, InviteePickerAction, InviteePickerEffect>

    // MARK: - Properties
    let store: Store
    private let observing: Task<Void, Never>

    var isSaving: Bool { store.currentState.saving }

    // MARK: - Init
    init(model: any InviteePickerScreenModel, confirm: @escaping @MainActor @Sendable ([Invitee], String?) -> Void) {
        let store = Store(model)
        self.store = store
        observing = Task {
            await store.observe { effect in
                switch effect {
                case .confirmed(let invitees, let mailboxId): confirm(invitees, mailboxId)
                }
            }
        }
    }

    deinit { observing.cancel() }
}

/// A change of the people an event invites.
enum CalendarAttendanceChange: Equatable, Sendable {

    case invite([Invitee], mailboxId: String?)
    case remove(address: String)

    func action(onlyOccurrence: Bool) -> ItemDetailsAction {
        switch self {
        case .invite(let invitees, let mailboxId):
            .invite(invitees, onlyOccurrence: onlyOccurrence, mailboxId: mailboxId)
        case .remove(let address): .removeAttendee(address: address, onlyOccurrence: onlyOccurrence)
        }
    }
}
