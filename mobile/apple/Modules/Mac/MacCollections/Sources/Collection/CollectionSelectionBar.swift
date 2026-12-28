import CoreKit
import MacKit
import SwiftUI

/// What can be done with the selected rows, floating over the foot of the table: one value for all of them, or the
/// trash.
struct CollectionSelectionBar: View {

    // MARK: - Dependencies
    let state: CollectionState
    let ids: [String]
    let page: CollectionPageActions
    let clear: () -> Void

    // MARK: - Body
    var body: some View {
        MacFloatingBar {
            Text("collection.selected \(ids.count)", bundle: .module).font(MacTypography.bodyStrong).monospacedDigit()
            Divider().frame(height: 16)
            ForEach(choices) { column in menu(column) }
            ForEach(flags) { column in flagMenu(column) }
            if state.offersDeletion(ids) {
                Button { page.delete(ids, "") } label: {
                    Label { Text("collection.delete", bundle: .module) } icon: { Image(systemName: "trash") }
                }
                .disabled(state.keptFromDeletion(ids))
                .accessibilityIdentifier(MacCollectionsIdentifiers.selectionDelete)
            }
            Button(action: clear) { Image(systemName: "xmark") }
                .macButton(.rowIcon)
                .macHelp(Text("collection.selected.clear", bundle: .module))
        }
        .macButton(.quiet)
        .fixedSize()
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacCollectionsIdentifiers.selectionBar)
    }
}

// MARK: - Subviews
private extension CollectionSelectionBar {

    /// The choices of a property. One of a multi-select is added to every item, or taken away when all of them hold it.
    func menu(_ column: CollectionColumn) -> some View {
        Menu {
            ForEach(column.options, id: \.key) { option in
                Button { choose(option, of: column) } label: {
                    if isHeldByAll(option, of: column) {
                        Label { Text(verbatim: option.label) } icon: { Image(systemName: "checkmark") }
                    } else {
                        Text(verbatim: option.label)
                    }
                }
            }
            Divider()
            Button { page.edit(.setChoices(propertyKey: column.propertyKey, keys: []), of: ids) } label: {
                Text("field.clear", bundle: .module)
            }
        } label: { label(column) }
            .menuStyle(.button)
            .menuIndicator(.hidden)
            .fixedSize()
    }

    func isHeldByAll(_ option: FieldOption, of column: CollectionColumn) -> Bool {
        state.editable(ids, column.propertyKey).allSatisfy {
            state.table?.heldKeys(of: column.propertyKey, in: $0).contains(option.key) == true
        }
    }

    func choose(_ option: FieldOption, of column: CollectionColumn) {
        guard column.kind == .multiSelect else {
            return page.edit(.setChoices(propertyKey: column.propertyKey, keys: [option.key]), of: ids)
        }
        let isHeld = isHeldByAll(option, of: column)
        page.send(.table(.changeChoices(
            itemIds: state.editable(ids, column.propertyKey),
            propertyKey: column.propertyKey,
            added: isHeld ? [] : [option.key],
            removed: isHeld ? [option.key] : []
        )))
    }

    func flagMenu(_ column: CollectionColumn) -> some View {
        Menu {
            Button { page.edit(.setFlag(propertyKey: column.propertyKey, isOn: true), of: ids) } label: {
                Text("field.flag.on", bundle: .module)
            }
            Button { page.edit(.setFlag(propertyKey: column.propertyKey, isOn: false), of: ids) } label: {
                Text("field.flag.off", bundle: .module)
            }
        } label: { label(column) }
            .menuStyle(.button)
            .menuIndicator(.hidden)
            .fixedSize()
    }

    /// The system draws the words of a menu fainter than those of a button, so they take the tone of the button beside.
    func label(_ column: CollectionColumn) -> some View {
        Label {
            Text(verbatim: column.name).foregroundStyle(Color.primary.opacity(0.8))
        } icon: {
            Image(systemName: column.kind.symbol)
        }
    }

    private var shown: [CollectionColumn] {
        (state.table?.columns ?? []).filter {
            $0.isEditable && TableColumnPreferences().isShown($0, databaseKey: state.header?.key)
                && !state.editable(ids, $0.propertyKey).isEmpty
        }
    }

    var choices: [CollectionColumn] {
        shown.filter { ($0.kind == .select || $0.kind == .multiSelect) && !$0.options.isEmpty }
    }

    var flags: [CollectionColumn] { shown.filter { $0.kind == .checkbox } }
}
