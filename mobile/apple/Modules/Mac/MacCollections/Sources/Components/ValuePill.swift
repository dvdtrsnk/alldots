import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// A choice of a select as a small tinted label.
struct ValuePill: View {

    // MARK: - Dependencies
    let option: FieldOption

    // MARK: - Body
    var body: some View {
        let tint = Color(macHex: option.color) ?? Color.secondary
        HStack(spacing: 4) {
            if let icon = option.icon, !AreaStyle.isSymbol(icon) {
                Text(verbatim: icon)
            }
            Text(verbatim: option.label)
        }
        .fontWeight(.medium)
        .foregroundStyle(tint.readable)
        .macChip(tint: tint)
    }
}

/// An item another item points at, as a small label that names it.
struct TargetPill: View {

    // MARK: - Dependencies
    let target: FieldTarget
    /// The property that holds the item: it tells the database of one that was just chosen, whose own is not read yet.
    var propertyKey: String?

    // MARK: - Body
    var body: some View {
        let tint = Color(macHex: target.color)
        HStack(spacing: 5) {
            Image(systemName: MacSymbols.database(databaseKey))
                .font(.system(size: 10, weight: .medium))
                .foregroundStyle(tint ?? Color.secondary)
            Text(verbatim: target.title.isEmpty ? String(localized: "item.untitled", bundle: .module) : target.title)
                .lineLimit(1)
            if target.isShared { SharedProjectMark().fixedSize() }
        }
        .foregroundStyle(.primary)
        .macChip(tint: tint)
    }

    private var databaseKey: String? { target.databaseKey ?? propertyKey.map(DatabaseKey.named(byRelation:)) }
}
