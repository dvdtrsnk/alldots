import Combine
import CoreKit
import Foundation

/// Thin adapter between a recorder panel and its shared screen model: republishes the state and forwards intents. It
/// owns the model; releasing it closes the shared ViewModel, which ends a take that is still open. It follows the state
/// for as long as it lives, so that what asks before a screen closes knows of the take while another screen covers the
/// recorder's.
@MainActor
final class RecorderViewModel: ObservableObject {

    // MARK: - Dependencies
    private let model: any RecorderScreenModel

    // MARK: - Published Properties
    @Published private(set) var state: RecorderState

    // MARK: - Properties
    private var following: Task<Void, Never>?

    // MARK: - Init
    init(model: any RecorderScreenModel) {
        self.model = model
        state = model.state
        let states = model.states()
        following = Task { [weak self] in
            for await state in states { self?.state = state }
        }
    }

    deinit {
        following?.cancel()
    }

    // MARK: - Methods
    /// Calls `onUploaded` once for each recording that reached the server, until the screen's task is cancelled.
    func observe(onUploaded: @escaping @MainActor () -> Void) async {
        for await effect in model.effects() {
            switch effect {
            case .uploaded: onUploaded()
            }
        }
    }

    func send(_ action: RecorderAction) {
        model.send(action)
    }

    /// Sends a file the person picked as a recording. The model copies it while the app may still read it, which is
    /// only while this call runs.
    func sendImport(of url: URL) {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        model.send(.importFile(path: url.path))
    }
}
