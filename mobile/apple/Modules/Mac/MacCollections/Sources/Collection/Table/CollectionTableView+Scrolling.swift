import CoreKit
import SwiftUI

// MARK: - Scrolling
extension CollectionTableView {

    /// Scrolls no further than it takes to show the whole cell the cursor moved to, in either direction. Every line
    /// has a fixed height, so its place is known before a lazy stack has laid it out.
    func reveal(_ cell: TableCursor.Cell?, lines: [TableLine], columns: [TableColumn]) {
        guard let cell, let index = lines.firstIndex(where: { $0.row?.ref == cell.row }) else { return }
        let top = lines[..<index].reduce(0) { sum, line in
            sum + (line.row == nil ? TableMetrics.headingHeight : TableMetrics.rowHeight)
        }
        var left: CGFloat = 0
        var width: CGFloat = 0
        if cell.column != TableCursor.title, let place = columns.firstIndex(where: { $0.id == cell.column }) {
            left = CollectionMetrics.margin + TableMetrics.gutter + preferences.titleWidth
                + columns[..<place].reduce(0) { $0 + $1.width }
            width = columns[place].width
        }
        let visible = viewport.visible
        // The title stays over the leading part of the table, so a cell under it is not in sight.
        let pinned = CollectionMetrics.margin + TableMetrics.gutter + preferences.titleWidth
        let target = CGPoint(
            x: cell.column == TableCursor.title ? visible.minX : TableViewport.offset(
                visible.minX + pinned,
                length: visible.width - pinned,
                toShow: left,
                left + width
            ) - pinned,
            y: TableViewport.offset(visible.minY, length: visible.height, toShow: top, top + TableMetrics.rowHeight)
        )
        if target != visible.origin { position.scrollTo(point: target) }
    }
}

/// What the table shows of its content. An object, because nothing is drawn from it while the table scrolls.
final class TableViewport {

    var visible = CGRect.zero

    /// The offset nearest to `offset` at which a viewport of `length` shows all from `start` to `end`.
    static func offset(_ offset: CGFloat, length: CGFloat, toShow start: CGFloat, _ end: CGFloat) -> CGFloat {
        if start < offset || end - start > length { return start }
        return end > offset + length ? end - length : offset
    }
}
