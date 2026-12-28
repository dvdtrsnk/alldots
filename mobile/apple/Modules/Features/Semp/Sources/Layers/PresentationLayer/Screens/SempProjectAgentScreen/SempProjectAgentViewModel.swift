import Combine
import CoreKit
import Foundation

/// Thin adapter between the project agent screen and its shared screen model: republishes the state, forwards intents
/// and maps each effect to the router. It owns the model; releasing it closes the shared ViewModel behind the model.
@MainActor
final class SempProjectAgentViewModel: ObservableObject {

    // MARK: - Dependencies
    private let model: any SempProjectAgentScreenModel
    private let router: any SempRouting

    // MARK: - Published Properties
    @Published private(set) var state: SempProjectAgentState

    // MARK: - Init
    init(model: any SempProjectAgentScreenModel, router: any SempRouting) {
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

    func send(_ action: SempProjectAgentAction) {
        model.send(action)
    }

    /// Hands over what the person left in the field of `section`, typed over `from`, and gives the section's text after
    /// it. The model knows it at once, while `state` follows its stream.
    func save(_ section: SempSection, from: String, text: String) -> String {
        model.send(.saveSection(section, from: from, text: text))
        return model.state.sections.text(of: section)
    }

    func retry() {
        model.send(.retry)
    }

    /// Accepts the proposed instructions, which replace all four parts, or discards them.
    func answerProposal(accept: Bool) {
        model.send(accept ? .acceptProposal : .discardProposal)
    }
}

// MARK: - Private
private extension SempProjectAgentViewModel {

    func route(_ effect: SempProjectAgentEffect) {
        switch effect {
        case .openThread(let threadId): router.showThread(threadId: threadId, title: nil)
        case .openRun(let runId, let messageId): router.showRun(runId: runId, messageId: messageId, spaceId: nil)
        }
    }
}
