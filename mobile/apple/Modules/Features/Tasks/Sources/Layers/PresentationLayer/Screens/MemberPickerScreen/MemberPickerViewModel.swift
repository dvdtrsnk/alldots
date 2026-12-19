import Combine
import CoreKit
import Foundation

/// Thin adapter between the member picker and its shared screen model: republishes the state, forwards intents and
/// hands the members the person ended with to the screen that opened the picker. It owns the model; releasing it
/// closes the shared ViewModel.
@MainActor
final class MemberPickerViewModel: ObservableObject {

    // MARK: - Dependencies
    private let model: any MemberPickerScreenModel
    private let onConfirmed: @MainActor ([String]) -> Void

    // MARK: - Published Properties
    @Published private(set) var state: MemberPickerState
    /// `true` once the person confirmed, which closes the picker.
    @Published private(set) var confirmed = false

    // MARK: - Init
    /// `onConfirmed` gets the user ids of the members the person ended with.
    init(model: any MemberPickerScreenModel, onConfirmed: @escaping @MainActor ([String]) -> Void) {
        self.model = model
        self.onConfirmed = onConfirmed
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

    func send(_ action: MemberPickerAction) {
        model.send(action)
    }
}

// MARK: - Private
private extension MemberPickerViewModel {

    func route(_ effect: MemberPickerEffect) {
        switch effect {
        case .confirmed(let userIds):
            confirmed = true
            onConfirmed(userIds)
        }
    }
}
