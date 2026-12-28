import CoreKit
import MacKit
import SwiftUI

/// The panels a heading of the page shows under itself.
struct CollectionPanels: Equatable {

    /// The section an item is being added to.
    var adding: String?
    /// The area whose name, colour and icon are being changed.
    var editing: String?
}

// MARK: - Panels
extension View {

    /// The popovers of a heading: the name of an item to add to its section, and the area it stands for.
    func sectionPanels(
        _ section: CollectionSection,
        state: CollectionState,
        panels: Binding<CollectionPanels>,
        page: CollectionPageActions
    ) -> some View {
        self
            .macPopover(isPresented: panels.isShown(\.adding, section.id), width: NewItemPanel.width) {
                let place = CollectionPageActions.CreationPlace.section(
                    id: section.id,
                    choice: section.kind == .option ? section.key : nil
                )
                NewItemPanel(
                    name: page.refusedTitle(place),
                    databaseKey: state.header?.key,
                    databaseName: section.title(),
                    isCreating: state.creating
                ) { name in
                    panels.wrappedValue.adding = nil
                    page.create(name, place)
                }
            }
            .macPopover(isPresented: panels.isShown(\.editing, section.id), width: 318) {
                AreaEditor(section: section, send: page.send) { panels.wrappedValue.editing = nil }
            }
    }
}

// MARK: - Bindings
private extension Binding where Value == CollectionPanels {

    @MainActor
    func isShown(_ panel: WritableKeyPath<CollectionPanels, String?>, _ id: String) -> Binding<Bool> {
        Binding<Bool>(
            get: { wrappedValue[keyPath: panel] == id },
            set: { if !$0, wrappedValue[keyPath: panel] == id { wrappedValue[keyPath: panel] = nil } }
        )
    }
}
