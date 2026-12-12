import DesignSystem
import SwiftUI

/// The editor of an item's page, shown in a sheet. It owns its draft: a draft held by the view that presents the sheet
/// re-renders that view, a row of the item's list, on every key, and the text view then gets a draft from before the
/// keys still on their way and drops them.
struct PageEditorSheet: View {

    // MARK: - Dependencies
    let save: (String) -> Void
    @Environment(\.dismiss)
    private var dismiss

    // MARK: - State
    @State private var draft: String

    // MARK: - Init
    init(markdown: String, save: @escaping (String) -> Void) {
        self.save = save
        _draft = State(initialValue: markdown)
    }

    // MARK: - Body
    var body: some View {
        NavigationStack {
            TextEditor(text: $draft)
                .padding(Theme.Spacing.small)
                .accessibilityIdentifier(CollectionsIdentifiers.pageEditorText)
                .navigationTitle(Text("page.editor.title", bundle: .module))
                .inlineNavigationTitle()
                .toolbar {
                    PlainToolbarItem(placement: .cancellationAction) {
                        Button { dismiss() } label: { Text("page.cancel", bundle: .module) }
                    }
                    ToolbarItem(placement: .confirmationAction) {
                        Button {
                            save(draft)
                            dismiss()
                        } label: { Text("page.save", bundle: .module) }
                        .accessibilityIdentifier(CollectionsIdentifiers.pageEditorSave)
                    }
                }
        }
        .accessibilityIdentifier(CollectionsIdentifiers.pageEditorSheet)
    }
}
