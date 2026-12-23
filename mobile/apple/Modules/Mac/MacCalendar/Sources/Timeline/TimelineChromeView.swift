import AppKit

/// The lines between the names of the days, the all-day row and the hours, the word at the row's leading edge, and the
/// arrow that opens a row that hides some of its items.
final class TimelineChromeView: NSView {

    // MARK: - Properties
    var stripHeight: CGFloat = 0 { didSet { if stripHeight != oldValue { changed() } } }
    var hidesItems = false { didSet { if hidesItems != oldValue { changed() } } }
    var isExpanded = false { didSet { if isExpanded != oldValue { changed() } } }
    /// Kept while the arrow stays: an element nobody holds is gone before it is asked anything.
    private var elements: [CalendarElement]?
    var toggle: (@MainActor () -> Void)?

    /// Where the arrow is, while there is one.
    var arrow: CGRect? {
        guard hidesItems || isExpanded else { return nil }
        // Under the words, which some languages need the whole width for.
        return CGRect(
            x: TimelineMetrics.gutter - 21, y: TimelineMetrics.headerHeight + TimelineMetrics.barPitch + 1, width: 14,
            height: TimelineMetrics.barHeight
        )
    }

    /// What the arrow does now.
    var arrowWords: String {
        String(localized: isExpanded ? "calendar.allDay.fewer" : "calendar.allDay.all", bundle: .module)
    }

    override var isFlipped: Bool { true }

    override func hitTest(_ point: NSPoint) -> NSView? { nil }

    override func setFrameSize(_ newSize: NSSize) {
        if newSize != frame.size { changed() }
        super.setFrameSize(newSize)
    }

    private func changed() {
        elements = nil
        needsDisplay = true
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

    // MARK: - Accessibility
    override func isAccessibilityElement() -> Bool { false }

    override func accessibilityChildren() -> [Any]? {
        if let elements { return elements }
        let made = [arrow].compactMap { $0 }.map { arrow in
            CalendarElement(
                MacCalendarIdentifiers.allDayArrow, label: arrowWords, frame: arrow, in: self
            ) { [weak self] in self?.toggle?() }
        }
        elements = made
        return made
    }
}
