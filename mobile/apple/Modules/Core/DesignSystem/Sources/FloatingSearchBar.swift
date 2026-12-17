import SwiftUI

/// A search field in a glass capsule with a close button beside it, kept above the keyboard by its screen's
/// safe-area inset.
public struct FloatingSearchBar: View {

    // MARK: - State
    @Binding var query: String
    let focus: FocusState<Bool>.Binding
    let isClosing: Bool

    // MARK: - Properties
    let placeholder: String
    let clearLabel: Text
    let closeLabel: Text
    let fieldIdentifier: String
    let closeIdentifier: String
    let submit: () -> Void
    let close: () -> Void

    // MARK: - Init
    public init(
        query: Binding<String>,
        focus: FocusState<Bool>.Binding,
        isClosing: Bool,
        placeholder: String,
        clearLabel: Text,
        closeLabel: Text,
        fieldIdentifier: String,
        closeIdentifier: String,
        submit: @escaping () -> Void,
        close: @escaping () -> Void
    ) {
        _query = query
        self.focus = focus
        self.isClosing = isClosing
        self.placeholder = placeholder
        self.clearLabel = clearLabel
        self.closeLabel = closeLabel
        self.fieldIdentifier = fieldIdentifier
        self.closeIdentifier = closeIdentifier
        self.submit = submit
        self.close = close
    }

    // MARK: - Body
    public var body: some View {
        HStack(spacing: Theme.Spacing.small) {
            HStack(spacing: Theme.Spacing.small) {
                Image(systemName: "magnifyingglass")
                    .foregroundStyle(Theme.Colors.secondaryText)
                TextField(placeholder, text: $query)
                    .focused(focus)
                    .submitLabel(.search)
                    .onSubmit {
                        submit()
                        focus.wrappedValue = false
                    }
                    .accessibilityIdentifier(fieldIdentifier)
                if !query.isEmpty {
                    Button { query = "" } label: {
                        Image(systemName: "xmark.circle.fill")
                            .foregroundStyle(Theme.Colors.secondaryText)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(clearLabel)
                }
            }
            .padding(Theme.Spacing.medium)
            .glassEffect(in: .capsule)

            Button(action: close) {
                Image(systemName: "xmark")
                    .frame(width: Theme.Layout.buttonHeight, height: Theme.Layout.buttonHeight)
            }
            .buttonStyle(.plain)
            .glassEffect(in: .circle)
            .accessibilityLabel(closeLabel)
            .accessibilityIdentifier(closeIdentifier)
        }
        .padding(.horizontal, Theme.Spacing.medium)
        .padding(.vertical, Theme.Spacing.small)
        .disabled(isClosing)
        .hidesFloatingControls()
    }
}
