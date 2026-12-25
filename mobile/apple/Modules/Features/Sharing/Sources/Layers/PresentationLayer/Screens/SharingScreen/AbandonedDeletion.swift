import CoreKit

/// A deletion of a shared project whose sheet was closed before it ended. It keeps the model, and with it the request,
/// until the project is gone, and has the app leave the project's page then. A deletion that is refused, or that leaves
/// the project shared after all, ends it too.
@MainActor
final class AbandonedDeletion {

    // MARK: - Dependencies
    private let model: any ProjectSharingScreenModel
    private let router: any SharingRouting

    // MARK: - State
    private var task: Task<Void, Never>?
    /// Set once the project was seen on its way to the trash, so that a shared one afterwards is one that stayed.
    private var wasEnding = false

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
                    if state.phase == .ending { self.wasEnding = true }
                    if state.writeFailure != nil || (self.wasEnding && state.phase == .shared) { self.task?.cancel() }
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
