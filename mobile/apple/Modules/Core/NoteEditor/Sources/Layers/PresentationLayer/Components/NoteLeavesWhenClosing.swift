import SwiftUI

/// Dismisses the screen the note is on once the shared ViewModel asked for it to leave: its page is gone for the
/// server, deleted or hidden because the app module that owns it was switched off.
struct NoteLeavesWhenClosing: ViewModifier {

    // MARK: - Dependencies
    let isClosing: Bool
    @Environment(\.dismiss)
    private var dismiss

    // MARK: - Body
    func body(content: Content) -> some View {
        content.onChange(of: isClosing) { _, isClosing in
            if isClosing { dismiss() }
        }
    }
}
