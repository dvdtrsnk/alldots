import AppKit

/// The hour lines behind the days, and the hour labels at the leading edge with the present time among them.
final class TimelineGridView: NSView {

    // MARK: - Properties
    var metrics = TimelineMetrics() { didSet { if metrics != oldValue { needsDisplay = true } } }
    /// The present, in minutes, while today is among the days shown.
    var now: Int? { didSet { if now != oldValue { needsDisplay = true } } }
    /// Where the block the pointer carries would start, said beside the hours.
    var carriedStart: Int? { didSet { if carriedStart != oldValue { needsDisplay = true } } }

    // MARK: - Init
    init() {
        super.init(frame: .zero)
        wantsLayer = true
        layerContentsRedrawPolicy = .onSetNeedsDisplay
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { nil }

    override var isFlipped: Bool { true }

    override func hitTest(_ point: NSPoint) -> NSView? { nil }

    override func setFrameSize(_ newSize: NSSize) {
        if newSize != frame.size { needsDisplay = true }
        super.setFrameSize(newSize)
    }

    // MARK: - Drawing
    override func draw(_ dirtyRect: NSRect) {
        for hour in 0...24 {
            let offset = metrics.y(hour * 60)
            guard dirtyRect.insetBy(dx: 0, dy: -10).minY <= offset, offset <= dirtyRect.maxY + 10 else { continue }
            CalendarPalette.line.setFill()
            CGRect(x: TimelineMetrics.gutter - 5, y: offset - 0.5, width: bounds.width, height: 1)
                .fill(using: .sourceOver)
            if metrics.hourHeight >= 84, hour < 24 { halfHour(at: metrics.y(hour * 60 + 30)) }
            if !isCovered(hour * 60) { label(CalendarFormats.hour(hour), at: offset, color: .secondaryLabelColor) }
        }
        // Beside the present time there is no room for it; the block says its start too.
        if let carriedStart, !isBesideNow(carriedStart), carriedStart % 60 != 0 || !isShown(carriedStart) {
            label(CalendarFormats.clock(carriedStart), at: metrics.y(carriedStart), color: .labelColor)
        }
        if let now {
            present(CalendarFormats.clock(now), at: metrics.y(now))
        }
    }

    private func halfHour(at offset: CGFloat) {
        CalendarPalette.line.withAlphaComponent(0.05).setFill()
        CGRect(x: TimelineMetrics.gutter, y: offset - 0.5, width: bounds.width, height: 1).fill(using: .sourceOver)
    }

    private func isShown(_ minutes: Int) -> Bool { minutes % 60 == 0 && !isCovered(minutes) }

    /// Whether the present time or the start of the carried block stands where the label of this hour would.
    private func isCovered(_ minutes: Int) -> Bool {
        if isBesideNow(minutes) { return true }
        guard let carriedStart, carriedStart != minutes else { return false }
        return isClose(carriedStart, to: minutes)
    }

    private func isBesideNow(_ minutes: Int) -> Bool { now.map { isClose($0, to: minutes) } ?? false }

    private func isClose(_ minutes: Int, to other: Int) -> Bool {
        abs(CGFloat(minutes - other)) < 15 / metrics.hourHeight * 60
    }

    /// The present time, white on a gold capsule.
    private func present(_ words: String, at offset: CGFloat) {
        let font = NSFont.monospacedDigitSystemFont(ofSize: 11, weight: .bold)
        let text = CalendarPainter.text(words, font: font, color: .white)
        let width = ceil(text.size().width) + 12
        let frame = CGRect(x: TimelineMetrics.gutter - 6 - width, y: offset - 8, width: width, height: 16)
        CalendarPalette.today.setFill()
        NSBezierPath(roundedRect: frame, xRadius: 8, yRadius: 8).fill()
        CalendarPainter.line(text, in: frame.insetBy(dx: 6, dy: 0))
    }

    private func label(_ words: String, at offset: CGFloat, color: NSColor) {
        let font = NSFont.monospacedDigitSystemFont(ofSize: 11.5, weight: .regular)
        let text = CalendarPainter.text(words, font: font, color: color, alignment: .right)
        CalendarPainter.line(text, in: CGRect(x: 2, y: offset - 7, width: TimelineMetrics.gutter - 11, height: 14))
    }
}

/// The line of the present: faint over every day shown, full over today.
final class TimelineNowLine: NSView {

    // MARK: - Properties
    /// The horizontal place of today, nil while it is not shown.
    var today: ClosedRange<CGFloat>? { didSet { if today != oldValue { needsDisplay = true } } }

    override var isFlipped: Bool { true }

    override func hitTest(_ point: NSPoint) -> NSView? { nil }

    // MARK: - Drawing
    override func draw(_ dirtyRect: NSRect) {
        guard let today else { return }
        let middle = bounds.midY
        // On whole points, so that a line of one point stays as strong as its colour on a 1x display.
        let top = (middle - 0.5).rounded(.down)
        CalendarPalette.today.withAlphaComponent(0.35).setFill()
        CGRect(x: 0, y: top, width: bounds.width, height: 1).fill(using: .sourceOver)
        CalendarPalette.today.setFill()
        CGRect(x: today.lowerBound, y: top, width: today.upperBound - today.lowerBound, height: 1).fill()
    }
}
