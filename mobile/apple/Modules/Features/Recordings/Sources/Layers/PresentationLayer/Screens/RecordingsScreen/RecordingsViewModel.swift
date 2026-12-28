import Combine
import CoreKit
import Foundation

/// Thin adapter between the recordings screen and its shared screen model: republishes the state, forwards intents and
/// maps each effect to the router. It owns the model; releasing it closes the shared ViewModel behind the model.
@MainActor
final class RecordingsViewModel: ObservableObject {

    // MARK: - Dependencies
    private let model: any RecordingsScreenModel
    private let router: any RecordingsRouting

    // MARK: - Published Properties
    @Published private(set) var state: RecordingsState
    /// Whether the shared ViewModel asked for the screen to leave the stack, as Transcripts was switched off.
    @Published private(set) var isClosing = false

    // MARK: - Init
    init(model: any RecordingsScreenModel, router: any RecordingsRouting) {
        self.model = model
        self.router = router
        state = model.state
    }

    // MARK: - Methods
    /// Applies shared state and routes shared effects until the screen's task is cancelled.
    func observe() async {
        await model.observe(
            onState: { [weak self] in self?.state = $0 },
            onEffect: { [weak self] in self?.route($0) }
        )
    }

    func send(_ action: RecordingsAction) {
        model.send(action)
    }

    /// Takes the model's state as it is now. A screen another one covered is not observed, so when it is revealed it
    /// still holds what it had published when it was covered, which the shared ViewModel can have left since: one that
    /// finished shows no recordings.
    func takeCurrentState() {
        let current = model.state
        if current != state { state = current }
    }

    /// Whether the screen leaves the stack: it was asked to, and `recorder` holds no take or file that only the
    /// recorder's own controls can end. Such a screen stays, with the recorder, until the take ends.
    func leaves(recorder: RecorderState) -> Bool {
        isClosing && !recorder.holdsATake
    }

    /// Reloads in place and returns once the list is no longer refreshing, which is what ends a pull to refresh.
    func refresh() async {
        model.send(.refresh)
        for await state in model.states() where !state.refreshing && state.phase != .loading {
            break
        }
    }
}

// MARK: - Private
private extension RecordingsViewModel {

    func route(_ effect: RecordingsEffect) {
        switch effect {
        case .openTranscript(let recordingId, let spaceId):
            router.showTranscript(recordingId: recordingId, spaceId: spaceId)
        case .close: isClosing = true
        }
    }
}
