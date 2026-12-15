import DesignSystem
import SwiftUI

/// The collection's search field, kept above the keyboard by its screen's safe-area inset.
struct CollectionSearchBar: View {

    // MARK: - State
    @Binding var query: String
    let focus: FocusState<Bool>.Binding
    let isClosing: Bool

    // MARK: - Properties
    let placeholder: String
    let submit: () -> Void
    let close: () -> Void

    // MARK: - Body
    var body: some View {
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
                    .accessibilityIdentifier(CollectionsIdentifiers.searchField)
            }
            .padding(Theme.Spacing.medium)
            .glassEffect(in: .capsule)

            Button(action: close) {
                Image(systemName: "xmark")
                    .frame(width: Theme.Layout.buttonHeight, height: Theme.Layout.buttonHeight)
            }
            .buttonStyle(.plain)
            .glassEffect(in: .circle)
            .accessibilityLabel(Text("picker.cancel", bundle: .module))
            .accessibilityIdentifier(CollectionsIdentifiers.closeSearch)
        }
        .padding(.horizontal, Theme.Spacing.medium)
        .padding(.vertical, Theme.Spacing.small)
        .disabled(isClosing)
    }
}
