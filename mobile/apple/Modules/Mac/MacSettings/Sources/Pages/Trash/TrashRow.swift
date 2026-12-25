import CoreKit
import MacKit
import SwiftUI

/// A deleted item or database as a row of the Trash.
struct TrashEntry: Identifiable, Equatable {

    // MARK: - Properties
    let id: String
    let title: String
    let symbol: String
    let detail: String
    /// Until it is deleted for good; nil while it has no deadline.
    let daysLeft: Int?

    // MARK: - Entries
    static func entries(of state: TrashState) -> [TrashEntry] {
        switch state.tab {
        case .items: state.items.map(TrashEntry.init)
        case .databases: state.databases.map(TrashEntry.init)
        }
    }
}

// MARK: - Init
extension TrashEntry {

    init(_ item: TrashItemRow) {
        let deleted = AccountFormat.relative(item.deletedAt).map { SettingsWords.text("trash.deleted", $0) }
        self.init(
            id: item.id,
            title: item.title.isEmpty ? String(localized: "trash.untitled", bundle: .module) : item.title,
            symbol: item.databaseKey == "emails" ? "envelope" : MacSymbols.database(item.databaseKey),
            detail: [item.databaseName, item.projectName, deleted]
                .compactMap { $0 }
                .filter { !$0.isEmpty }
                .joined(separator: " · "),
            daysLeft: item.daysLeft
        )
    }

    init(_ database: TrashDatabaseRow) {
        self.init(
            id: database.id, title: database.name, symbol: MacSymbols.database(nil),
            detail: [SettingsWords.text("trash.database.items", database.itemCount), database.projectName]
                .compactMap { $0 }.joined(separator: " · "),
            daysLeft: database.daysLeft
        )
    }
}

/// How the shared model is told to restore rows: one by its id, several through its selection, which starts empty.
enum TrashRestore {

    static func actions(_ ids: [String], in state: TrashState) -> [TrashAction] {
        guard ids.count > 1 else { return ids.map { .restore(id: $0) } }
        let start: [TrashAction] = state.selecting ? [.toggleSelecting, .toggleSelecting] : [.toggleSelecting]
        return start + ids.map { .toggle(id: $0) } + [.restoreSelected]
    }
}

/// A row of the Trash: what it was, when it went and how long it stays, with its own restore under the pointer.
struct TrashRow: View {

    // MARK: - Dependencies
    let entry: TrashEntry
    let isSelected: Bool
    let restore: () -> Void
    @State private var isHovering = false

    /// From this many days on, the time left is told with emphasis.
    private static let lastDays = 3

    // MARK: - Body
    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: entry.symbol)
                .font(MacTypography.body)
                .foregroundStyle(.secondary)
                .frame(width: 22)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 1) {
                Text(verbatim: entry.title).lineLimit(1)
                Text(verbatim: entry.detail).font(MacTypography.caption).foregroundStyle(.secondary).lineLimit(1)
            }
            Spacer(minLength: 12)
            if isHovering {
                Button(action: restore) { Text("trash.restore", bundle: .module) }
                    .macButton(.chip())
                    .accessibilityIdentifier(MacSettingsIdentifiers.trashRestorePrefix + entry.id)
            } else if let daysLeft = entry.daysLeft {
                Text(verbatim: SettingsWords.text("trash.daysLeft", daysLeft))
                    .font(MacTypography.caption.monospacedDigit())
                    .foregroundStyle(daysLeft <= Self.lastDays ? AnyShapeStyle(.orange) : AnyShapeStyle(.secondary))
            }
        }
        .font(MacTypography.body)
        .padding(.horizontal, 10)
        .frame(height: 44)
        .macRow(isSelected: isSelected)
        .macHover($isHovering)
        .help(entry.title)
        .accessibilityElement(children: .contain)
        .accessibilityAddTraits(isSelected ? .isSelected : [])
        .accessibilityAction(named: Text("trash.restore", bundle: .module), restore)
        .accessibilityIdentifier(MacSettingsIdentifiers.trashRowPrefix + entry.id)
    }
}
