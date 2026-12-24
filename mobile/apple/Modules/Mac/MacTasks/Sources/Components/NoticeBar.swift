import DesignSystem
import MacKit
import SwiftUI

/// A line that floats over the bottom of a page for a moment: a deleted task offered back, or why a change was not
/// saved.
struct NoticeBar: View {

    // MARK: - Dependencies
    var symbol: String?
    let text: String
    let action: Text
    let textIdentifier: String
    let actionIdentifier: String
    let run: () -> Void

    // MARK: - Body
    var body: some View {
        MacFloatingBar {
            if let symbol {
                Image(systemName: symbol).foregroundStyle(.orange).accessibilityHidden(true)
            }
            Text(verbatim: text)
                .lineLimit(2)
                .help(text)
                .accessibilityIdentifier(textIdentifier)
            Button(action: run) { action.fontWeight(.semibold).foregroundStyle(Theme.Colors.appAccent) }
                .buttonStyle(.macQuiet)
                .accessibilityIdentifier(actionIdentifier)
        }
        .frame(maxWidth: 520)
        .transition(.opacity)
    }
}
