import Combine
import CoreKit
import Foundation

/// Thin adapter between the transcript screen and its shared screen model: republishes the state, forwards intents and
/// maps each effect to the router. It owns the model; releasing it closes the shared ViewModel, which releases the
/// player.
@MainActor
final class TranscriptViewModel: ObservableObject {

    // MARK: - Dependencies
    private let model: any TranscriptScreenModel
    private let router: any RecordingsRouting

    // MARK: - Published Properties
    @Published private(set) var state: TranscriptState
    /// Whether the shared ViewModel asked for the screen to leave the stack, as Transcripts was switched off.
    @Published private(set) var isClosing = false

    // MARK: - Init
    init(model: any TranscriptScreenModel, router: any RecordingsRouting) {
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

    func send(_ action: TranscriptAction) {
        model.send(action)
    }

    /// Takes the model's state as it is now. A screen another one covered is not observed, so when it is revealed it
    /// still holds what it had published when it was covered, which the shared ViewModel can have left since: one that
    /// finished shows nothing of the transcript.
    func takeCurrentState() {
        let current = model.state
        if current != state { state = current }
    }

    /// Reloads in place and returns once the transcript is no longer refreshing.
    func refresh() async {
        model.send(.refresh)
        for await state in model.states() where !state.refreshing && state.phase != .loading {
            break
        }
    }
}

// MARK: - Private
private extension TranscriptViewModel {

    func route(_ effect: TranscriptEffect) {
        switch effect {
        case .openEvent(let eventId): router.showEvent(eventId: eventId)
        case .close: isClosing = true
        }
    }
}
