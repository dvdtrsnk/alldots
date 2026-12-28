import CoreKit
import MacKit
import SwiftUI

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
        rating
        if ids.count == 1, state.tree != nil, state.layout == .list, row.row.takesNewParent { nesting }
        // One who can only read a shared project can still leave it.
        if !state.keptFromDeletion(ids), ids.count > 1 || !row.row.readOnly || row.row.isShared {
            Divider()
            Button(role: .destructive) { page.delete(ids, row.row.title) } label: {
                Label { Text("collection.delete", bundle: .module) } icon: { Image(systemName: "trash") }
            }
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
        if let rename, row.row.mayEdit("title") {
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

    /// The stars, which a pointer sets in the row, for the keyboard and for several items at once.
    @ViewBuilder var rating: some View {
        if let column = state.table?.columns.first(where: { $0.propertyKey == RatingStars.propertyKey }),
            column.kind == .number, column.isEditable, !state.editable(ids, column.propertyKey).isEmpty {
            Menu {
                ForEach(1...RatingStars.maximum, id: \.self) { stars in
                    Button { rate(stars, column) } label: { Text(verbatim: RatingStars.label(stars)) }
                }
                Button { rate(nil, column) } label: { Text("field.clear", bundle: .module) }
            } label: {
                Label { Text(verbatim: column.name) } icon: { Image(systemName: "star") }
            }
        }
    }

    func rate(_ stars: Int?, _ column: CollectionColumn) {
        page.edit(.setNumber(propertyKey: column.propertyKey, number: stars.map(Double.init)), of: ids)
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
                && !state.editable(ids, column.propertyKey).isEmpty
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
