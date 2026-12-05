import Combine
import CoreKit
import Foundation

/// Thin adapter between the invitee picker and its shared screen model: republishes the state, forwards intents and
/// hands the confirmed invitees to the sheet. It owns the model; releasing it closes the shared ViewModel.
@MainActor
final class InviteePickerViewModel: ObservableObject {

    // MARK: - Dependencies
    private let model: any InviteePickerScreenModel
    private let onConfirm: @MainActor ([Invitee], String?) -> Void

    // MARK: - Published Properties
    @Published private(set) var state: InviteePickerState

    // MARK: - Init
    /// `onConfirm` gets the confirmed invitees and the mailbox to send from.
    init(model: any InviteePickerScreenModel, onConfirm: @escaping @MainActor ([Invitee], String?) -> Void) {
        self.model = model
        self.onConfirm = onConfirm
        state = model.state
    }

    // MARK: - Methods
    /// Applies shared state and effects until the picker's task is cancelled.
    func observe() async {
        await model.observe(
            onState: { [weak self] in self?.state = $0 },
            onEffect: { [weak self] in self?.route($0) }
        )
    }

    func send(_ action: InviteePickerAction) {
        model.send(action)
    }
}

// MARK: - Private
private extension InviteePickerViewModel {

    func route(_ effect: InviteePickerEffect) {
        switch effect {
        case .confirmed(let invitees, let mailboxId): onConfirm(invitees, mailboxId)
        }
    }
}
