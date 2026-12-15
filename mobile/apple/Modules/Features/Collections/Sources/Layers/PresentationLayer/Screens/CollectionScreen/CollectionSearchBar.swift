import DesignSystem
import SwiftUI

/// The collection's search field, kept above the keyboard by its screen's safe-area inset.
struct CollectionSearchBar: View {

    // MARK: - State
    @Binding var query: String
    @FocusState private var isFocused: Bool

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
                    .focused($isFocused)
                    .submitLabel(.search)
                    .onSubmit {
                        submit()
                        isFocused = false
                    }
                    .accessibilityIdentifier(CollectionsIdentifiers.searchField)
            }
            .padding(Theme.Spacing.medium)
            .glassEffect(in: .capsule)

            Button {
                isFocused = false
                close()
            } label: {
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
        .task { isFocused = true }
    }
}
