import AppKit
import MacKit
import SwiftUI

/// Asks over the window whether the draft of the quick create panel may go, for as long as `isAsked`. The question can
/// end without an answer, when what asked goes on by itself. A SwiftUI alert then closes its sheet while the window
/// is laid out, and AppKit crashes in the animation of it, so it is a `MacAlert`.
struct MacDiscardQuestion: NSViewRepresentable {

    // MARK: - Dependencies
    let isAsked: Bool
    /// Takes the person's answer, true when the draft may go. It is false when there is no window to ask over or it
    /// goes away with the question, so that nobody waits for it; not called when `isAsked` ended the question.
    let answered: @MainActor (Bool) -> Void

    // MARK: - NSViewRepresentable
    func makeNSView(context: Context) -> QuestionView { QuestionView() }

    func updateNSView(_ view: QuestionView, context: Context) {
        view.answered = answered
        view.isAsked = isAsked
    }

    static func dismantleNSView(_ view: QuestionView, coordinator: ()) {
        guard view.isAsked else { return }
        view.isAsked = false
        // The model is not to change while the views are being updated.
        let answered = view.answered
        Task { answered(false) }
    }

    // MARK: - QuestionView
    final class QuestionView: NSView {

        // MARK: - Properties
        var answered: @MainActor (Bool) -> Void = { _ in }
        var isAsked = false {
            didSet {
                guard isAsked != oldValue else { return }
                question?.cancel()
                question = isAsked ? Task { [weak self] in await self?.ask() } : nil
            }
        }
        private var question: Task<Void, Never>?

        private var alert: MacAlert {
            MacAlert(
                title: String(localized: "create.discard.title", bundle: .module), message: "",
                confirm: String(localized: "create.discard.confirm", bundle: .module),
                cancel: String(localized: "create.discard.keep", bundle: .module), isDestructive: true
            )
        }

        // MARK: - Methods
        private func ask() async {
            let goes = if let window { await alert.present(over: window) } else { false }
            guard !Task.isCancelled else { return }
            // The next question can come before the view hears that this one is over.
            isAsked = false
            answered(goes)
        }
    }
}
