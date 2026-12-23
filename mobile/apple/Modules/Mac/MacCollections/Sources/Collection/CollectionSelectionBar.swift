import CoreKit
import DesignSystem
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
        HStack(spacing: 2) {
            Text("collection.selected \(ids.count)", bundle: .module)
                .font(MacTypography.bodyStrong)
                .foregroundStyle(Theme.Colors.appAccent)
                .monospacedDigit()
                .padding(.leading, 10)
                .padding(.trailing, 8)
            Divider().frame(height: 16).padding(.trailing, 4)
            ForEach(choices) { column in menu(column) }
            ForEach(flags) { column in flagMenu(column) }
            Button { page.delete(ids, "") } label: {
                Label { Text("collection.delete", bundle: .module) } icon: { Image(systemName: "trash") }
            }
            .accessibilityIdentifier(MacCollectionsIdentifiers.selectionDelete)
            Button(action: clear) { Image(systemName: "xmark") }
                .buttonStyle(.macIcon)
                .macHelp(Text("collection.selected.clear", bundle: .module))
        }
        .buttonStyle(.macQuiet)
        .padding(.horizontal, 6)
        .frame(height: 38)
        .background(.regularMaterial, in: .rect(cornerRadius: MacMetrics.Radius.large))
        .overlay {
            RoundedRectangle(cornerRadius: MacMetrics.Radius.large)
                .strokeBorder(Color.primary.opacity(0.1), lineWidth: 1)
        }
        .shadow(color: .black.opacity(0.16), radius: 14, y: 5)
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
        ids.allSatisfy { state.table?.heldKeys(of: column.propertyKey, in: $0).contains(option.key) == true }
    }

    func choose(_ option: FieldOption, of column: CollectionColumn) {
        guard column.kind == .multiSelect, let table = state.table else {
            return page.edit(.setChoices(propertyKey: column.propertyKey, keys: [option.key]), of: ids)
        }
        let isHeld = isHeldByAll(option, of: column)
        table.choices(
            adding: isHeld ? [] : [option.key],
            removing: isHeld ? [option.key] : [],
            of: column.propertyKey,
            for: ids
        ).forEach { page.send(.table($0)) }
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

    func label(_ column: CollectionColumn) -> some View {
        Label { Text(verbatim: column.name) } icon: { Image(systemName: column.kind.symbol) }
    }

    private var shown: [CollectionColumn] {
        (state.table?.columns ?? []).filter {
            $0.isEditable && TableColumnPreferences().isShown($0, databaseKey: state.header?.key)
        }
    }

    var choices: [CollectionColumn] {
        shown.filter { ($0.kind == .select || $0.kind == .multiSelect) && !$0.options.isEmpty }
    }

    var flags: [CollectionColumn] { shown.filter { $0.kind == .checkbox } }
}
