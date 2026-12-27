import CoreKit
import SwiftUI

extension View {

    /// The alert about `question` ([`BringText`]), for the view that shows the picker: an alert under a sheet is not
    /// shown. Only its buttons call `confirm`, `onlyMe` and `cancel`; `onlyMe` is nil where the person has no link of
    /// their own. While the copy is brought (`.bringing`) there is no alert, a refused one asks again, and the caller
    /// passes `isReady: false` while something else has to be said first.
    public func bringQuestion(
        _ question: BringQuestion?,
        isReady: Bool = true,
        confirm: @escaping @MainActor () -> Void,
        onlyMe: (@MainActor () -> Void)?,
        cancel: @escaping @MainActor () -> Void
    ) -> some View {
        modifier(
            BringQuestionAlert(
                question: question, isReady: isReady, confirm: confirm, onlyMe: onlyMe, cancel: cancel
            )
        )
    }
}

private struct BringQuestionAlert: ViewModifier {

    // MARK: - Dependencies
    let question: BringQuestion?
    let isReady: Bool
    let confirm: @MainActor () -> Void
    let onlyMe: (@MainActor () -> Void)?
    let cancel: @MainActor () -> Void

    // MARK: - Body
    func body(content: Content) -> some View {
        let shown = question.flatMap { $0.phase == .bringing ? nil : $0 }
        return content
            .alert(
                Text(verbatim: shown.map { BringText($0).title } ?? ""),
                // SwiftUI sets this to `false` after every button, so only the buttons tell the caller anything.
                isPresented: Binding(get: { isReady && shown != nil }, set: { _ in }),
                presenting: shown
            ) { _ in
                Button(action: confirm) { Text("people.bring.confirm", bundle: .module) }
                    .accessibilityIdentifier(ItemMovesIdentifiers.bringConfirm)
                if let onlyMe {
                    Button(action: onlyMe) { Text("people.bring.onlyMe", bundle: .module) }
                        .accessibilityIdentifier(ItemMovesIdentifiers.bringOnlyMe)
                }
                Button(role: .cancel, action: cancel) { Text("common.cancel", bundle: .module) }
                    .accessibilityIdentifier(ItemMovesIdentifiers.bringCancel)
            } message: { question in
                Text(verbatim: BringText(question).message)
            }
    }
}
