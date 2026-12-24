import DesignSystem
import SwiftUI

/// The field that searches or filters what is below it. It is a fill, so it stands on a page, in a bar and in a panel,
/// and it is as wide as its place. `focused(_:)`, `onSubmit`, `onKeyPress` and `onExitCommand` go on it as on a
/// `TextField`.
public struct MacSearchField: View {

    // MARK: - Dependencies
    @Binding private var text: String
    private let prompt: Text
    @FocusState private var isFocused: Bool
    @Environment(\.macStandsOnOwnGlass)
    private var isOnOwnGlass

    // MARK: - Init
    public init(text: Binding<String>, prompt: Text) {
        _text = text
        self.prompt = prompt
    }

    // MARK: - Body
    public var body: some View {
        HStack(spacing: 6) {
            Image(systemName: "magnifyingglass")
                .font(.system(size: 12, weight: .medium))
                .foregroundStyle(.secondary)
                .accessibilityHidden(true)
            TextField(text: $text, prompt: prompt.foregroundStyle(MacColors.secondaryOnGlass)) { prompt }
                .textFieldStyle(.plain)
                .font(MacTypography.body)
                .focused($isFocused)
            if !text.isEmpty { clearButton }
        }
        .padding(.leading, 9)
        .padding(.trailing, 6)
        .frame(height: MacMetrics.Glass.group)
        .background(Color.primary.opacity(isOnOwnGlass ? 0 : MacMetrics.Fill.hover), in: .capsule)
        .macEdge(isDrawn: !isOnOwnGlass, in: .capsule)
        .overlay {
            if isFocused { Capsule().strokeBorder(Theme.Colors.appAccent.opacity(0.5), lineWidth: 2) }
        }
        .contentShape(.capsule)
        .onTapGesture { isFocused = true }
    }
}

// MARK: - Subviews
private extension MacSearchField {

    var clearButton: some View {
        Button {
            text = ""
            isFocused = true
        } label: {
            Image(systemName: "xmark.circle.fill")
                .font(.system(size: 12))
                .foregroundStyle(.secondary)
                .frame(width: 18, height: 18)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .macHelp(Text("search.clear", bundle: .module))
        .accessibilityIdentifier(MacKitIdentifiers.searchClear)
        // An identifier put on the whole field would otherwise replace this one.
        .accessibilityElement(children: .contain)
    }
}
