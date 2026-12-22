import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// What the layouts of a collection ask of its page.
@MainActor
struct CollectionPageActions {

    let send: (CollectionAction) -> Void
    /// Opens an item where the modifier keys say, or in the given place.
    let open: (CollectionRow, MacDisposition?) -> Void
    /// Space: looks at a file, or at any other item beside the page.
    let look: (CollectionRow) -> Void
    /// Shows the file of a property in Quick Look.
    let preview: (_ itemId: String, _ propertyKey: String) -> Void
    /// Saves one edit on every item given; the third names the item the edit was made on.
    let edit: (ItemAction.Edit, [String], String?) -> Void
    /// Asks before the items go to the trash.
    let delete: (_ ids: [String], _ title: String) -> Void
    let create: (String, CreationPlace) -> Void

    // MARK: - Creation
    /// Where the name of a new item was typed: in the panel of the page, in the last row, or for a section.
    enum CreationPlace {

        case page, row
        case section(CollectionSection)
    }

    // MARK: - Methods
    func edit(_ edit: ItemAction.Edit, of ids: [String], on edited: String? = nil) { self.edit(edit, ids, edited) }
}

/// The panels a heading of the page shows under itself.
struct CollectionPanels: Equatable {

    /// The section an item is being added to.
    var adding: String?
    /// The area whose name, colour and icon are being changed.
    var editing: String?
}

/// The measures all layouts of a collection share.
enum CollectionMetrics {

    static let margin: CGFloat = 24
}

/// The menu of an item in any layout: where to open it, its value in every select, its place among the projects and
/// the trash. With several items selected it is for all of them.
struct CollectionRowMenu: View {

    // MARK: - Dependencies
    let row: TableRow
    let ids: [String]
    let state: CollectionState
    let page: CollectionPageActions
    let rename: (() -> Void)?

    // MARK: - Body
    var body: some View {
        if ids.count == 1 { opening }
        changing
        if ids.count == 1, state.tree != nil, state.layout == .list { nesting }
        Divider()
        Button(role: .destructive) { page.delete(ids, row.row.title) } label: {
            Label { Text("collection.delete", bundle: .module) } icon: { Image(systemName: "trash") }
        }
    }
}

// MARK: - Subviews
private extension CollectionRowMenu {

    @ViewBuilder var opening: some View {
        Button { page.open(row.row, nil) } label: {
            Label { Text("collection.open", bundle: .module) } icon: { Image(systemName: "arrow.up.forward") }
        }
        Button { page.open(row.row, .newTab) } label: {
            Label { Text("collection.openInTab", bundle: .module) } icon: { Image(systemName: "plus.square.on.square") }
        }
        Button { page.open(row.row, .peek) } label: {
            Label { Text("table.openAside", bundle: .module) } icon: { Image(systemName: "sidebar.right") }
        }
        if let file { Button { page.preview(row.ref.id, file) } label: {
            Label { Text("collection.quickLook", bundle: .module) } icon: { Image(systemName: "eye") }
        } }
        Divider()
        if let rename {
            Button(action: rename) {
                Label { Text("collection.rename", bundle: .module) } icon: { Image(systemName: "pencil") }
            }
        }
    }

    @ViewBuilder var changing: some View {
        ForEach(selects) { column in
            Menu {
                ForEach(column.options, id: \.key) { option in
                    Button {
                        page.edit(.setChoices(propertyKey: column.propertyKey, keys: [option.key]), of: ids)
                    } label: {
                        if held(in: column) == option.key {
                            Label { Text(verbatim: option.label) } icon: { Image(systemName: "checkmark") }
                        } else {
                            Text(verbatim: option.label)
                        }
                    }
                }
            } label: {
                Label { Text(verbatim: column.name) } icon: { Image(systemName: column.kind.symbol) }
            }
        }
    }

    @ViewBuilder var nesting: some View {
        Divider()
        Button { page.send(.tree(.openMovePicker(projectId: row.ref.id))) } label: {
            Label { Text("collection.tree.moveUnder", bundle: .module) } icon: {
                Image(systemName: "folder.badge.plus")
            }
        }
        if row.hasParent {
            Button { page.send(.tree(.clearParent(projectId: row.ref.id))) } label: {
                Label { Text("collection.tree.topLevel", bundle: .module) } icon: {
                    Image(systemName: "arrow.up.to.line")
                }
            }
        }
    }

    /// The selects a menu can offer: those the person may change, with a list short enough to read in one.
    var selects: [CollectionColumn] {
        (state.table?.columns ?? []).filter { column in
            column.kind == .select && column.isEditable && (2...12).contains(column.options.count)
                && TableColumnPreferences().isShown(column, databaseKey: state.header?.key)
        }
    }

    func held(in column: CollectionColumn) -> String? {
        guard ids.count == 1, case .choices(let options)? = state.table?.cells[row.ref.id]?[column.propertyKey]?.content
        else { return nil }
        return options.first?.key
    }

    /// The property that holds the item's file, when it has one.
    var file: String? {
        state.table?.cells[row.ref.id]?.first { if case .blob = $0.value.content { true } else { false } }?.key
    }
}
