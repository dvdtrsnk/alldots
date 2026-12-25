import AppKit
import Combine
import MacKit

/// The deletion of one project from a page. A shared one is asked about and ended first; any other is deleted as every
/// item is. One runs at a time, so that a second request asks nothing twice. It goes with its page: nothing is asked or
/// deleted for a page that is gone.
@MainActor
final class ProjectDeletion: ObservableObject {

    // MARK: - Dependencies
    private let shared: MacSharedProjectDeletion

    // MARK: - Properties
    private var running: Task<Void, Never>?

    // MARK: - Init
    init(_ shared: MacSharedProjectDeletion) {
        self.shared = shared
    }

    isolated deinit { running?.cancel() }

    // MARK: - Methods
    /// `ordinary` deletes the project as any item; `gone` runs when the server took the shared one.
    func run(
        _ projectId: String,
        title: String,
        ordinary: @escaping @MainActor () -> Void,
        gone: @escaping @MainActor () -> Void
    ) {
        guard running == nil else { return }
        let window = NSApp.keyWindow
        running = Task { [weak self, shared] in
            let outcome = await shared(projectId, title: title, over: window)
            guard let self else { return }
            running = nil
            switch outcome {
            case .ordinary: ordinary()
            case .handled: break
            case .gone: gone()
            }
        }
    }
}
