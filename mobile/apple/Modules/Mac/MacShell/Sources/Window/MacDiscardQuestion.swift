import AppKit
import MacKit
import SwiftUI

/// Asks over the window whether the draft of the quick create panel may go, for as long as there is a `question`. It
/// can end without an answer, when what asked goes on by itself. A SwiftUI alert then closes its sheet while the window
/// is laid out, and AppKit crashes in the animation of it, so it is a `MacAlert`.
struct MacDiscardQuestion: NSViewRepresentable {

    // MARK: - Dependencies
    /// The question that waits for an answer; another one takes the place of the one on the screen.
    let question: UUID?
    /// Takes the person's answer, true when the draft may go. It is false when there is no window to ask over or it
    /// goes away with the question, so that nobody waits for it; not called when `question` changed before.
    let answered: @MainActor (UUID, Bool) -> Void

    // MARK: - NSViewRepresentable
    func makeNSView(context: Context) -> QuestionView { QuestionView() }

    func updateNSView(_ view: QuestionView, context: Context) {
        view.answered = answered
        view.question = question
    }

    // MARK: - QuestionView
    final class QuestionView: NSView {

        // MARK: - Properties
        var answered: @MainActor (UUID, Bool) -> Void = { _, _ in }
        var question: UUID? {
            didSet {
                guard question != oldValue else { return }
                asking?.cancel()
                asking = question.map { question in Task { await ask(question) } }
            }
        }
        private var asking: Task<Void, Never>?

        private var alert: MacAlert {
            MacAlert(
                title: String(localized: "create.discard.title", bundle: .module), message: "",
                confirm: String(localized: "create.discard.confirm", bundle: .module),
                cancel: String(localized: "create.discard.keep", bundle: .module), isDestructive: true
            )
        }

        // MARK: - NSView
        /// Ends the question when the view leaves its window. SwiftUI dismantles a view only once nothing holds it any
        /// more, and until then the sheet would stay over the window and what asked would wait.
        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            guard window == nil, let question else { return }
            self.question = nil
            // The model is not to change while the views are being updated.
            Task { answered(question, false) }
        }

        // MARK: - Methods
        private func ask(_ question: UUID) async {
            let goes = if let window { await alert.present(over: window) } else { false }
            guard !Task.isCancelled else { return }
            self.question = nil
            answered(question, goes)
        }
    }
}
