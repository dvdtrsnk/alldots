import CoreKit

/// A deletion of a shared project whose sheet was closed before it ended. It keeps the model, and with it the request,
/// until the project is gone, and has the app leave the project's page then; a refused deletion ends it too.
@MainActor
final class AbandonedDeletion {

    // MARK: - Dependencies
    private let model: any ProjectSharingScreenModel
    private let router: any SharingRouting

    // MARK: - State
    private var task: Task<Void, Never>?

    // MARK: - Init
    init(model: any ProjectSharingScreenModel, router: any SharingRouting) {
        self.model = model
        self.router = router
    }

    // MARK: - Methods
    /// The task holds `self` until it ends.
    func start() {
        task = Task {
            await model.observe(
                onState: { state in
                    if state.writeFailure != nil { self.task?.cancel() }
                },
                onEffect: { effect in
                    if case .projectGone = effect {
                        self.router.closeAbandonedProject()
                        self.task?.cancel()
                    }
                }
            )
            task = nil
        }
    }
}
