import Combine
import CoreKit
import Foundation

/// Thin adapter between the page of an event and its shared screen model: republishes the state, forwards intents and
/// maps each effect to the router. It owns the model; releasing it closes the shared ViewModel behind the model.
/// `pageRefused` runs once, when the server refuses the member the page.
@MainActor
final class MeetingViewModel: ObservableObject {

    // MARK: - Dependencies
    private let model: any MeetingScreenModel
    private let router: any RecordingsRouting
    private let pageRefused: @MainActor () -> Void
    private var refusalReported = false

    // MARK: - Published Properties
    @Published private(set) var state: MeetingState

    // MARK: - Init
    init(
        model: any MeetingScreenModel,
        router: any RecordingsRouting,
        pageRefused: @escaping @MainActor () -> Void
    ) {
        self.model = model
        self.router = router
        self.pageRefused = pageRefused
        state = model.state
    }

    // MARK: - Methods
    /// Applies shared state and routes shared effects until the screen's task is cancelled.
    func observe() async {
        await model.observe(
            onState: { [weak self] in self?.apply($0) },
            onEffect: { [weak self] in self?.route($0) }
        )
    }

    func send(_ action: MeetingAction) {
        model.send(action)
    }

    /// Waits until the write of the page is over, which the time limit of its requests ends. The title of the new task
    /// when it was refused, nil when it was added or the caller is cancelled first.
    func refusedTask() async -> String? {
        while model.state.working {
            do { try await Task.sleep(for: .milliseconds(50)) } catch { return nil }
        }
        return model.state.refusedTask
    }

    /// Whether a write of the page is on its way, as the shared state says now.
    var isWriting: Bool { model.state.working }

    /// Reloads in place and returns once the page is no longer refreshing.
    func refresh() async {
        model.send(.refresh)
        for await state in model.states() where !state.refreshing && state.phase != .loading {
            break
        }
    }
}

// MARK: - Private
private extension MeetingViewModel {

    func apply(_ new: MeetingState) {
        state = new
        if new.pageRefused && !refusalReported {
            refusalReported = true
            pageRefused()
        }
    }

    func route(_ effect: MeetingEffect) {
        switch effect {
        case .showTask(let taskId): router.showTask(taskId: taskId)
        case .showRecording(let recordingId): router.showTranscript(recordingId: recordingId, spaceId: nil)
        case .showNotes(let eventId): router.showNotes(eventId: eventId)
        case .showDetails(let eventId): router.showEventDetails(eventId: eventId)
        }
    }
}
