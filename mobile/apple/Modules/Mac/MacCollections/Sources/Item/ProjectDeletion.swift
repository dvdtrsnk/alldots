import AppKit
import Combine
import CoreKit
import MacKit

/// The deletion of one project from a page. A shared one is asked about and ended first; any other is deleted as every
/// item is. One runs at a time, so that a second request asks nothing twice.
@MainActor
final class ProjectDeletion: ObservableObject {

    // MARK: - Dependencies
    private let shared: MacSharedProjectDeletion

    // MARK: - Properties
    private var isRunning = false

    // MARK: - Init
    init(_ shared: MacSharedProjectDeletion) {
        self.shared = shared
    }

    // MARK: - Methods
    /// `ordinary` deletes the project as any item; `gone` runs when the server took the shared one.
    func run(
        _ projectId: String,
        title: String,
        ordinary: @escaping @MainActor () -> Void,
        gone: @escaping @MainActor () -> Void
    ) {
        guard !isRunning else { return }
        isRunning = true
        let window = NSApp.keyWindow
        Task {
            let outcome = await shared(projectId, title: title, over: window)
            isRunning = false
            switch outcome {
            case .ordinary: ordinary()
            case .handled: break
            case .gone: gone()
            }
        }
    }
}
