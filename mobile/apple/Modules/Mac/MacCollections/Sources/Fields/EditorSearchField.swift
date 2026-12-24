import MacKit
import SwiftUI

/// The field on top of a popover that lists things: typing narrows the list, ↑ ↓ move over it and Return takes the
/// row. It has the focus as soon as the popover opens.
struct EditorSearchField: View {

    // MARK: - Dependencies
    @Binding var text: String
    let prompt: String
    let move: (Int) -> Void
    let submit: () -> Void
    @FocusState private var isFocused: Bool

    // MARK: - Body
    var body: some View {
        MacSearchField(text: $text, prompt: prompt) {
            submit()
            isFocused = true
        }
        .focused($isFocused)
        .macInitialFocus($isFocused)
        .onKeyPress(.upArrow) { move(-1); return .handled }
        .onKeyPress(.downArrow) { move(1); return .handled }
        .accessibilityIdentifier(MacCollectionsIdentifiers.editorSearch)
        .padding(MacMetrics.Spacing.small)
    }
}

/// One row of such a list: filled while the pointer or the keyboard is on it.
struct EditorRow<Content: View>: View {

    // MARK: - Dependencies
    let isCurrent: Bool
    let action: () -> Void
    @ViewBuilder let content: Content

    // MARK: - Body
    var body: some View {
        Button(action: action) {
            HStack(spacing: 8) { content }
                .frame(maxWidth: .infinity, minHeight: 28, alignment: .leading)
                .padding(.horizontal, 8)
                .macRow(isSelected: isCurrent)
        }
        .buttonStyle(.plain)
        .padding(.horizontal, 6)
    }
}
