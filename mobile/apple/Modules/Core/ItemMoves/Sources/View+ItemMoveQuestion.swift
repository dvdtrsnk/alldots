import CoreKit
import SwiftUI

extension View {

    /// The alert about `move` ([`ItemMoveText`]). Only its buttons call `confirm` and `dismiss`. While the caller shows
    /// a sheet of its own it passes `isReady: false`, and the alert waits for it to close.
    public func itemMoveQuestion(
        _ move: ItemMoveView,
        isReady: Bool = true,
        confirm: @escaping @MainActor () -> Void,
        dismiss: @escaping @MainActor () -> Void
    ) -> some View {
        modifier(ItemMoveQuestion(text: ItemMoveText(move), isReady: isReady, confirm: confirm, dismiss: dismiss))
    }
}

private struct ItemMoveQuestion: ViewModifier {

    // MARK: - Dependencies
    let text: ItemMoveText?
    let isReady: Bool
    let confirm: @MainActor () -> Void
    let dismiss: @MainActor () -> Void

    // MARK: - Body
    func body(content: Content) -> some View {
        content
            .alert(
                Text(verbatim: text?.title ?? ""),
                // SwiftUI sets this to `false` after every button, so only the buttons tell the caller anything.
                isPresented: Binding(get: { isReady && text != nil }, set: { _ in }),
                presenting: text
            ) { text in
                if text.asks {
                    Button(action: confirm) { Text("itemMove.confirm", bundle: .module) }
                        .accessibilityIdentifier(ItemMovesIdentifiers.confirm)
                    Button(role: .cancel, action: dismiss) { Text("itemMove.cancel", bundle: .module) }
                        .accessibilityIdentifier(ItemMovesIdentifiers.cancel)
                } else {
                    Button(action: dismiss) { Text("itemMove.ok", bundle: .module) }
                        .accessibilityIdentifier(ItemMovesIdentifiers.ok)
                }
            } message: { text in
                Text(verbatim: text.message)
            }
    }
}
