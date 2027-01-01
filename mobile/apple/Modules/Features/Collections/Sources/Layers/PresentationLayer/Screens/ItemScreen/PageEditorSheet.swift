import CoreKit
import DesignSystem
import SwiftUI

/// The editor of an item's page, shown in a sheet. It keeps the page it was opened with for as long as it is open and
/// saves its draft against that page, so what was written elsewhere meanwhile is merged with it or refuses it, not
/// overwritten. It owns its draft: a draft held by the view that presents the sheet re-renders that view, the item's
/// screen, on every key, and the text view then gets a draft from before the keys still on their way and drops them.
struct PageEditorSheet: View {

    // MARK: - Dependencies
    let save: (ItemAction.Page) -> Void
    @Environment(\.dismiss)
    private var dismiss

    // MARK: - State
    @State private var opened: PageView
    @State private var draft: String

    // MARK: - Init
    init(page: PageView, save: @escaping (ItemAction.Page) -> Void) {
        self.save = save
        _opened = State(initialValue: page)
        _draft = State(initialValue: page.markdown)
    }

    static func saving(_ draft: String, over opened: PageView) -> ItemAction.Page {
        .save(markdown: draft, version: opened.version, base: opened.markdown)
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
                            save(Self.saving(draft, over: opened))
                            dismiss()
                        } label: { Text("page.save", bundle: .module) }
                        .accessibilityIdentifier(CollectionsIdentifiers.pageEditorSave)
                    }
                }
        }
        .accessibilityIdentifier(CollectionsIdentifiers.pageEditorSheet)
    }
}
