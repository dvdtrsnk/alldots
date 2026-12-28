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
        FloatingSearchBar(
            query: $query,
            focus: focus,
            isClosing: isClosing,
            placeholder: placeholder,
            clearLabel: Text("field.clear", bundle: .module),
            closeLabel: Text("picker.cancel", bundle: .module),
            fieldIdentifier: CollectionsIdentifiers.searchField,
            closeIdentifier: CollectionsIdentifiers.closeSearch,
            submit: submit,
            close: close
        )
    }
}
