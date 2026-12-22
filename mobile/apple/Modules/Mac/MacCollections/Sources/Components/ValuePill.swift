import CoreKit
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
                Text(verbatim: icon).font(.system(size: 11))
            }
            Text(verbatim: option.label).lineLimit(1)
        }
        .font(.system(size: 12, weight: .medium))
        .foregroundStyle(tint.readable)
        .padding(.horizontal, 7)
        .frame(height: 20)
        .background(tint.opacity(0.15), in: .rect(cornerRadius: 5))
    }
}

/// An item another item points at, as a small label that names it.
struct TargetPill: View {

    // MARK: - Dependencies
    let target: FieldTarget
    /// The property that holds the item: it tells the database of one that was just chosen, whose own is not read yet.
    var propertyKey: String?
    var isHovering = false

    // MARK: - Body
    var body: some View {
        let tint = Color(macHex: target.color)
        HStack(spacing: 5) {
            Image(systemName: MacSymbols.database(databaseKey))
                .font(.system(size: 10, weight: .medium))
                .foregroundStyle(tint ?? Color.secondary)
            Text(verbatim: target.title.isEmpty ? String(localized: "item.untitled", bundle: .module) : target.title)
                .lineLimit(1)
        }
        .font(.system(size: 12.5))
        .foregroundStyle(.primary)
        .padding(.horizontal, 6)
        .frame(height: 21)
        .background(
            (tint ?? Color.primary).opacity(isHovering ? 0.18 : (tint == nil ? 0.06 : 0.11)),
            in: .rect(cornerRadius: 5)
        )
    }

    private var databaseKey: String? { target.databaseKey ?? propertyKey.map(DatabaseKey.named(byRelation:)) }
}
