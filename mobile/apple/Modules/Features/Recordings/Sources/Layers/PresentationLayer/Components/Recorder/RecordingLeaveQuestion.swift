import Combine
import CoreKit
import SwiftUI

/// The question asked before something closes the screen or sheet of a recorder that holds a take
/// (`RecorderState.holdsATake`). A screen or sheet owns one: the screen with the recorder has it follow the recorder,
/// its buttons that close it go through `ask(then:)`, and `asksBeforeLeavingRecording(_:)` shows the question.
@MainActor
public final class RecordingLeaveQuestion: ObservableObject {

    // MARK: - Published Properties
    /// Whether the recorder holds a take, so that nothing may close without the question.
    @Published public private(set) var isHeld = false
    @Published private(set) var isAsking = false

    // MARK: - Properties
    private weak var recorder: RecorderViewModel?
    private var following: AnyCancellable?
    /// What the person asked for, which waits for the answer.
    private var close: (@MainActor () -> Void)?

    // MARK: - Init
    public init() {}

    // MARK: - Methods
    func follow(_ recorder: RecorderViewModel) {
        self.recorder = recorder
        following = recorder.$state.sink { [weak self] in self?.take($0) }
    }

    /// The page with the recorder is gone, so there is no take to ask about.
    public func forget() {
        recorder = nil
        following = nil
        isHeld = false
        drop()
    }

    /// Runs `close` at once when the recorder holds no take, and otherwise only once the person discards the recording.
    public func ask(then close: @escaping @MainActor () -> Void) {
        guard let recorder, recorder.state.holdsATake else { return close() }
        self.close = close
        isAsking = true
    }

    func stay() {
        drop()
    }

    /// Discards the recording and runs what was asked for. A recorder that is saving ignores the discard and ends with
    /// its screen.
    func discard() {
        guard let close else { return }
        drop()
        recorder?.send(.discard)
        close()
    }

    /// The dialog is off the screen. What was asked for stays, as the system may say so before it runs the button.
    func hide() {
        isAsking = false
    }

    // MARK: - Private
    private func take(_ state: RecorderState) {
        isHeld = state.holdsATake
        if !state.holdsATake { drop() }
    }

    private func drop() {
        close = nil
        isAsking = false
    }
}

// MARK: - View
extension View {

    /// Shows `question` while it is asked.
    public func asksBeforeLeavingRecording(_ question: RecordingLeaveQuestion) -> some View {
        modifier(RecordingLeaveAlert(question: question))
    }
}

private struct RecordingLeaveAlert: ViewModifier {

    @ObservedObject var question: RecordingLeaveQuestion

    func body(content: Content) -> some View {
        content
            // A host that something else tears down answers nothing, and what was asked for would keep it, and with it
            // its recorder, alive.
            .onDisappear { question.stay() }
            .alert(
                Text("recorder.leave.title", bundle: .module),
                isPresented: Binding(get: { question.isAsking }, set: { shown in if !shown { question.hide() } })
            ) {
                Button(role: .cancel) { question.stay() } label: { Text("recorder.leave.stay", bundle: .module) }
                Button(role: .destructive) { question.discard() } label: {
                    Text("recorder.leave.discard", bundle: .module)
                }
            }
    }
}
