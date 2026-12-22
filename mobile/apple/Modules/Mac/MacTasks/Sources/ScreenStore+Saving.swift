import CoreKit
import MacKit

// MARK: - Stores
typealias TasksStore = ScreenStore<TasksState, TasksAction, TasksEffect>
typealias ItemDetailsStore = ScreenStore<ItemDetailsState, ItemDetailsAction, ItemDetailsEffect>
typealias InviteePickerStore = ScreenStore<InviteePickerState, InviteePickerAction, InviteePickerEffect>

// MARK: - Saving
extension ScreenStore {

    /// For a page that is going away: keeps the store, and with it the shared ViewModel, until `isSaving` is over,
    /// because releasing the model cancels the requests that are still on their way.
    func finishSaving(while isSaving: @escaping (State) -> Bool) {
        guard isSaving(currentState) else { return }
        Task { [self] in
            let waiting = Task {
                await observe()
            }
            let limit = ContinuousClock.now + .seconds(60)
            while isSaving(currentState), ContinuousClock.now < limit {
                try? await Task.sleep(for: .milliseconds(100))
            }
            waiting.cancel()
        }
    }
}
