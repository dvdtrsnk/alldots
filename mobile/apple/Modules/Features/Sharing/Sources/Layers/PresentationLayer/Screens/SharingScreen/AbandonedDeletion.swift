import CoreKit

/// A deletion of a shared project whose sheet was closed before it ended. It keeps the model, and with it the request,
/// until the project is gone, and has the app leave the project's page then. A deletion that is refused, or that leaves
/// the project shared after all, ends it too, and so does the end of the task that waits for it.
@MainActor
final class AbandonedDeletion {

    // MARK: - Constants
    /// How long it waits for a deletion that does not end, such as one whose reads keep failing.
    static let limit: Duration = .seconds(600)

    // MARK: - Dependencies
    private let model: any ProjectSharingScreenModel
    private let router: any SharingRouting

    // MARK: - State
    private var observation: Task<Void, Never>?

    // MARK: - Init
    init(model: any ProjectSharingScreenModel, router: any SharingRouting) {
        self.model = model
        self.router = router
    }

    // MARK: - Methods
    /// Returns once the deletion ended, `limit` passed or the surrounding task is cancelled.
    func wait(limit: Duration = AbandonedDeletion.limit) async {
        let observation = Task {
            await model.observe(
                onState: { state in
                    // A request still running has `working` set, so a shared project here is one that stayed.
                    if state.writeFailure != nil || (state.phase == .shared && !state.working) {
                        self.observation?.cancel()
                    }
                },
                onEffect: { effect in
                    if case .projectGone = effect {
                        self.router.closeAbandonedProject()
                        self.observation?.cancel()
                    }
                }
            )
        }
        self.observation = observation
        let timeout = Task {
            try? await Task.sleep(for: limit)
            if !Task.isCancelled { observation.cancel() }
        }
        await withTaskCancellationHandler {
            await observation.value
        } onCancel: {
            observation.cancel()
        }
        timeout.cancel()
        self.observation = nil
    }
}
