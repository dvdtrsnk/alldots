import MacKit
import SwiftUI

/// The field on top of a popover that lists things: typing narrows the list, ↑ ↓ move over it and Return takes the
/// row. It has the focus as soon as the popover opens.
struct EditorSearchField: View {

    // MARK: - Dependencies
    @Binding var text: String
    let prompt: Text
    let move: (Int) -> Void
    let submit: () -> Void
    @FocusState private var isFocused: Bool

    // MARK: - Body
    var body: some View {
        TextField(text: $text, prompt: prompt) { prompt }
            .textFieldStyle(.plain)
            .font(MacTypography.body)
            .focused($isFocused)
            .padding(.horizontal, 12)
            .frame(height: 34)
            .onAppear { isFocused = true }
            .onKeyPress(.upArrow) { move(-1); return .handled }
            .onKeyPress(.downArrow) { move(1); return .handled }
            .onSubmit {
                submit()
                isFocused = true
            }
            .accessibilityIdentifier(MacCollectionsIdentifiers.editorSearch)
    }
}

/// One row of such a list: filled while the pointer or the keyboard is on it.
struct EditorRow<Content: View>: View {

    // MARK: - Dependencies
    let isCurrent: Bool
    let action: () -> Void
    @ViewBuilder let content: Content
    @State private var isHovering = false

    // MARK: - Body
    var body: some View {
        Button(action: action) {
            HStack(spacing: 8) { content }
                .frame(maxWidth: .infinity, minHeight: 28, alignment: .leading)
                .padding(.horizontal, 8)
                .background(
                    Color.primary.opacity(isLit ? 0.07 : 0),
                    in: .rect(cornerRadius: MacMetrics.Radius.small)
                )
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .onHover { isHovering = $0 }
        .padding(.horizontal, 4)
    }

    private var isLit: Bool { isCurrent || isHovering }
}
