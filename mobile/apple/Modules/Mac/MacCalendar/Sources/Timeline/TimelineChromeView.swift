import AppKit

/// The lines between the names of the days, the all-day row and the hours, the word at the row's leading edge, and the
/// arrow that opens a row that hides some of its items.
final class TimelineChromeView: NSView {

    // MARK: - Properties
    var span = 7
    var stripHeight: CGFloat = 0 { didSet { if stripHeight != oldValue { needsDisplay = true } } }
    var hidesItems = false { didSet { if hidesItems != oldValue { needsDisplay = true } } }
    var isExpanded = false { didSet { if isExpanded != oldValue { needsDisplay = true } } }

    /// Where the arrow is, while there is one.
    var arrow: CGRect? {
        guard hidesItems || isExpanded else { return nil }
        // Under the words, which some languages need the whole width for.
        return CGRect(
            x: TimelineMetrics.gutter - 21, y: TimelineMetrics.headerHeight + TimelineMetrics.barPitch + 1, width: 14,
            height: TimelineMetrics.barHeight
        )
    }

    override var isFlipped: Bool { true }

    override func hitTest(_ point: NSPoint) -> NSView? { nil }

    override func setFrameSize(_ newSize: NSSize) {
        if newSize != frame.size { needsDisplay = true }
        super.setFrameSize(newSize)
    }

    // MARK: - Drawing
    override func draw(_ dirtyRect: NSRect) {
        CalendarPalette.line.setFill()
        let top = TimelineMetrics.headerHeight
        CGRect(x: 0, y: top - 1, width: bounds.width, height: 1).fill(using: .sourceOver)
        CGRect(x: 0, y: top + stripHeight, width: bounds.width, height: 1).fill(using: .sourceOver)
        let words = CalendarPainter.text(
            String(localized: "calendar.allDay", bundle: .module), font: .systemFont(ofSize: 10.5),
            color: .secondaryLabelColor, alignment: .right
        )
        CalendarPainter.line(words, in: CGRect(
            x: 0, y: top + 2, width: TimelineMetrics.gutter - 7, height: TimelineMetrics.barHeight
        ))
        guard let arrow else { return }
        let name = isExpanded ? "chevron.up" : "chevron.down"
        CalendarPainter.symbol(name, color: .secondaryLabelColor, size: 8, weight: .bold)?.drawUpright(
            in: CGRect(x: arrow.minX + 1, y: arrow.midY - 4, width: 8, height: 8)
        )
    }
}
