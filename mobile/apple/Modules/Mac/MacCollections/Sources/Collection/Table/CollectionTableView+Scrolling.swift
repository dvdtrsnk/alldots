import AppKit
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
        let visible = TableViewport.inSight(
            viewport.visible, scrollBar: Self.scrollBar, isSelecting: !cursor.selected.isEmpty
        )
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

    /// How wide a scroll bar is that always shows; the others lie over the table for a moment.
    private static var scrollBar: CGFloat {
        guard NSScroller.preferredScrollerStyle == .legacy else { return 0 }
        return NSScroller.scrollerWidth(for: .regular, scrollerStyle: .legacy)
    }
}

/// What the table shows of its content. An object, because nothing is drawn from it while the table scrolls.
final class TableViewport {

    var visible = CGRect.zero

    /// The part of `visible` that nothing covers. SwiftUI counts the scroll bars at the foot and at the trailing edge
    /// to it, and the bar of the selection floats over the foot.
    static func inSight(_ visible: CGRect, scrollBar: CGFloat, isSelecting: Bool) -> CGRect {
        let foot = isSelecting ? max(CollectionMetrics.selectionBarRoom, scrollBar) : scrollBar
        return CGRect(
            x: visible.minX,
            y: visible.minY,
            width: visible.width - scrollBar,
            height: visible.height - foot
        )
    }

    /// The offset nearest to `offset` at which a viewport of `length` shows all from `start` to `end`.
    static func offset(_ offset: CGFloat, length: CGFloat, toShow start: CGFloat, _ end: CGFloat) -> CGFloat {
        if start < offset || end - start > length { return start }
        return end > offset + length ? end - length : offset
    }
}
