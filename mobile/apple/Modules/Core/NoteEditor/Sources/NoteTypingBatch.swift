import CoreKit
import Foundation

/// Typed text of the edited block, waiting while keys keep coming and sent once typing pauses. The shared layer can
/// answer typed text with a change of its own (a Markdown prefix turns the block into its type); the editor then sets
/// its text, and SwiftUI's `TextEditor` never writes back a key it takes in before it shows that text. Sent only in
/// a pause, the text comes back changed while no keys are on the way.
@MainActor
final class NoteTypingBatch {

    // MARK: - Dependencies
    private let pause: Duration

    // MARK: - State
    private var waiting: (runs: [NoteEditorRun], send: @MainActor ([NoteEditorRun]) -> Void)?
    private var timer: Task<Void, Never>?

    // MARK: - Init
    init(pause: Duration = .milliseconds(100)) {
        self.pause = pause
    }

    /// Whether typed text waits to be sent.
    var isWaiting: Bool { waiting != nil }

    // MARK: - Methods
    /// Makes `runs` the typed text that waits, sent by `send` once nothing more is typed for the pause.
    func add(_ runs: [NoteEditorRun], send: @escaping @MainActor ([NoteEditorRun]) -> Void) {
        waiting = (runs, send)
        timer?.cancel()
        timer = Task { [weak self, pause] in
            try? await Task.sleep(for: pause)
            guard !Task.isCancelled else { return }
            self?.flush()
        }
    }

    /// Sends the typed text that waits now: anything else the editor sends reads the text as it was typed.
    func flush() {
        timer?.cancel()
        timer = nil
        guard let waiting else { return }
        self.waiting = nil
        waiting.send(waiting.runs)
    }
}
