import CoreKit
import MacKit
import SwiftUI

/// The names of the columns over the table. A click orders the rows by the column, a second one the other way and a
/// third gives the collection's own order back; the edge between two columns drags to resize, a double click on it
/// resets, and a column is dragged by its name to another place.
struct TableHeaderView: View {

    // MARK: - Dependencies
    let table: CollectionTable
    let columns: [TableColumn]
    let titleWidth: CGFloat
    /// How far the table is scrolled to the side, which the title's name does not follow.
    let scrolledX: CGFloat
    @Binding var preferences: TableColumnPreferences
    let databaseKey: String?
    let sort: (ColumnSort?) -> Void

    // MARK: - State
    @State private var moving: (key: String, offset: CGFloat)?
    /// The width a column had when its edge was taken.
    @State private var startWidth: CGFloat?

    // MARK: - Body
    var body: some View {
        HStack(spacing: 0) {
            HStack(spacing: 0) {
                Color.clear.frame(width: TableMetrics.gutter)
                cell(key: TableCursor.title, name: table.titleName, symbol: "textformat", width: titleWidth)
            }
            .background { MacColors.page.padding(.leading, -CollectionMetrics.margin) }
            .offset(x: scrolledX)
            .zIndex(2)
            ForEach(columns) { column in
                cell(
                    key: column.id,
                    name: column.column.name,
                    symbol: column.column.kind.symbol,
                    width: column.width
                )
                .offset(x: moving?.key == column.id ? moving?.offset ?? 0 : 0)
                .opacity(moving?.key == column.id ? 0.6 : 1)
                .zIndex(moving?.key == column.id ? 1 : 0)
                .simultaneousGesture(reorder(column))
            }
        }
        .frame(height: TableMetrics.headerHeight)
    }
}

// MARK: - Subviews
private extension TableHeaderView {

    func cell(key: String, name: String, symbol: String, width: CGFloat) -> some View {
        let direction = self.direction(of: key)
        return Button { cycleSort(key) } label: {
            HStack(spacing: 5) {
                Image(systemName: symbol).font(.system(size: 10.5)).foregroundStyle(.tertiary)
                Text(verbatim: name).lineLimit(1)
                if let direction {
                    Image(systemName: direction ? "arrow.down" : "arrow.up").font(.system(size: 9, weight: .bold))
                }
                Spacer(minLength: 0)
            }
            .font(.system(size: 12))
            .foregroundStyle(direction == nil ? .secondary : .primary)
            .padding(.horizontal, TableMetrics.cellPadding)
            .frame(maxHeight: .infinity)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .help(name)
        .accessibilityValue(order(direction))
        .accessibilityIdentifier(MacCollectionsIdentifiers.columnPrefix + key)
        .contextMenu { menu(key) }
        .frame(width: width)
        .overlay(alignment: .trailing) { edge(key, width: width) }
    }

    /// The hairline between two columns with a wider strip around it to take hold of.
    func edge(_ key: String, width: CGFloat) -> some View {
        Rectangle()
            .fill(TableMetrics.line)
            .frame(width: 1)
            .padding(.leading, 7)
            .contentShape(.rect)
            .pointerStyle(.columnResize)
            .gesture(
                DragGesture(minimumDistance: 1, coordinateSpace: .global)
                    .onChanged { value in
                        let start = startWidth ?? width
                        startWidth = start
                        preferences.resize(key, to: start + value.translation.width)
                    }
                    .onEnded { _ in startWidth = nil }
            )
            .simultaneousGesture(TapGesture(count: 2).onEnded { preferences.widths[key] = nil })
            .accessibilityHidden(true)
    }

    @ViewBuilder
    func menu(_ key: String) -> some View {
        if isSortable(key) {
            Button { sort(ColumnSort(propertyKey: propertyKey(key), isDescending: false)) } label: {
                Label { Text("table.sort.ascending", bundle: .module) } icon: { Image(systemName: "arrow.up") }
            }
            Button { sort(ColumnSort(propertyKey: propertyKey(key), isDescending: true)) } label: {
                Label { Text("table.sort.descending", bundle: .module) } icon: { Image(systemName: "arrow.down") }
            }
            if direction(of: key) != nil {
                Button { sort(nil) } label: { Text("table.sort.none", bundle: .module) }
            }
            Divider()
        }
        // What dragging the column and its edge does.
        Button { preferences.resize(key, to: width(of: key) + Self.widthStep) } label: {
            Text("table.column.widen", bundle: .module)
        }
        Button { preferences.resize(key, to: width(of: key) - Self.widthStep) } label: {
            Text("table.column.narrow", bundle: .module)
        }
        if key != TableCursor.title {
            Button { move(key, by: -1) } label: { Text("table.column.moveLeft", bundle: .module) }
                .disabled(columns.first?.id == key)
            Button { move(key, by: 1) } label: { Text("table.column.moveRight", bundle: .module) }
                .disabled(columns.last?.id == key)
            Divider()
            Button { preferences.shown[key] = false } label: {
                Label { Text("table.column.hide", bundle: .module) } icon: { Image(systemName: "eye.slash") }
            }
        }
    }
}

// MARK: - Order
private extension TableHeaderView {

    static var widthStep: CGFloat { 40 }

    func width(of key: String) -> CGFloat { columns.first { $0.id == key }?.width ?? titleWidth }

    func order(_ isDescending: Bool?) -> Text {
        switch isDescending {
        case nil: Text(verbatim: "")
        case false: Text("table.sort.ascending", bundle: .module)
        case true: Text("table.sort.descending", bundle: .module)
        }
    }

    func move(_ key: String, by step: Int) {
        preferences.move(
            key,
            by: step,
            shown: columns.map(\.id),
            among: preferences.ordered(table.columns, databaseKey: databaseKey)
        )
    }

    func propertyKey(_ key: String) -> String { key == TableCursor.title ? table.titleKey : key }

    func isSortable(_ key: String) -> Bool {
        key == TableCursor.title || table.columns.first { $0.propertyKey == key }?.isSortable == true
    }

    /// Whether the rows are ordered by the column downwards; nil when they are not ordered by it.
    func direction(of key: String) -> Bool? {
        guard let sort = table.sort, sort.propertyKey == propertyKey(key) else { return nil }
        return sort.isDescending
    }

    func cycleSort(_ key: String) {
        guard isSortable(key) else { return }
        switch direction(of: key) {
        case nil: sort(ColumnSort(propertyKey: propertyKey(key), isDescending: false))
        case false: sort(ColumnSort(propertyKey: propertyKey(key), isDescending: true))
        case true: sort(nil)
        }
    }

    func reorder(_ column: TableColumn) -> some Gesture {
        DragGesture(minimumDistance: 8, coordinateSpace: .global)
            .onChanged { value in
                if startWidth == nil { moving = (column.id, value.translation.width) }
            }
            .onEnded { value in
                defer { moving = nil }
                guard moving != nil, startWidth == nil else { return }
                move(column, by: value.translation.width)
            }
    }

    /// Puts the column where its middle was dropped.
    func move(_ column: TableColumn, by offset: CGFloat) {
        var left: CGFloat = 0
        var middles: [(key: String, middle: CGFloat)] = []
        for shown in columns {
            middles.append((shown.id, left + shown.width / 2))
            left += shown.width
        }
        guard let own = middles.first(where: { $0.key == column.id })?.middle else { return }
        let target = middles.first { $0.key != column.id && $0.middle > own + offset }?.key
        preferences.move(
            column.id,
            before: target,
            among: preferences.ordered(table.columns, databaseKey: databaseKey)
        )
    }
}

/// The measures of the table.
enum TableMetrics {

    static let rowHeight: CGFloat = 32
    static let headerHeight: CGFloat = 32
    static let headingHeight: CGFloat = 42
    /// The room before the title, for the box that selects the row.
    static let gutter: CGFloat = 40
    static let cellPadding: CGFloat = 8
    /// How far each level of the tree moves a title to the right.
    static let indent: CGFloat = 20
    static let line = Color.primary.opacity(0.08)
}

// MARK: - Symbols
extension FieldKind {

    /// The symbol a column or a property of this kind is recognized by.
    var symbol: String {
        switch self {
        case .text: "text.alignleft"
        case .longText: "text.justifyleft"
        case .number: "number"
        case .select: "chevron.down.circle"
        case .multiSelect: "tag"
        case .date: "calendar"
        case .time: "clock"
        case .checkbox: "checkmark.square"
        case .relation: "arrow.up.right"
        case .file: "paperclip"
        case .url: "link"
        case .member: "person.2"
        }
    }
}
