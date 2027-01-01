import AppKit
import CoreKit
import MacKit

/// The time axis of the diary: rows of years, months and days that show one moment (`cursor`, in days since 1970) in
/// their middles, each at its own scale, so a day sits under its month and the month under its year.
///
/// Whichever row the person scrolls drives the others: every scroll event places all of them in the same frame. A move
/// to a period (a click, Today, a turn of the page) is a Core Animation keyframe animation of every row, sampled from
/// one curve of the cursor and played by the render server, so it keeps its frame rate while the page beside it is laid
/// out; a display link only gives the rows the periods they come to. A click or a scroll catches a move where it is
/// drawn.
///
/// The rows hold a window of years. When the cursor comes near its edge the axis asks for a window around the day it
/// reached (`onMove`); because the rows agree on the moment and not on an offset, the new window takes the old one's
/// place in the middle of a scroll. The selection stays.
@MainActor
final class JournalAxisNSView: NSView {

    // MARK: - Callbacks
    /// A period was clicked with these modifier keys.
    var onSelect: (JournalAxisCell, NSEvent.ModifierFlags) -> Void = { _, _ in }
    var onMove: (String) -> Void = { _ in }
    /// A scroll along the page over the axis, which belongs to the page under it.
    var onPageScroll: (NSEvent) -> Void = { _ in }
    /// The menu of a period.
    var menuForCell: (JournalAxisCell) -> NSMenu? = { _ in nil }
    /// A move of the Vim cursor, which answers whether there was a period to go to.
    var onVimMove: (MacVimDirection) -> Bool = { _ in false }

    // MARK: - Properties
    /// Moves to a period at once, without the animation.
    var reducesMotion = false
    var rowViews: [JournalAxisRowView] = []
    private var signatures: [JournalAxisRowSignature] = []
    private var selection = JournalSelection(kind: .day, start: "")
    private var today = ""
    /// The moment in the middle of every row; nil until the rows have been placed on the selection.
    var cursor: Double?
    var motion: Motion?
    var motions = 0
    var link: CADisplayLink?
    /// The day the axis asked a window around, until it comes.
    var askedAround: String?
    var gesture: ScrollGesture?
    var press: Press?
    var restTimer: Timer?
    private var laidOutWidth: CGFloat = 0
    private let monitor = JournalScrollMonitor()
    private var elements: [String: JournalAxisElement] = [:]

    /// A move of the rows under way.
    struct Motion {

        let id: Int
        let target: Double
    }

    /// A two-finger scroll that began over the axis: the row it began on, the way it goes and the events held back
    /// until that is known.
    struct ScrollGesture {

        let row: JournalAxisRowView?
        var direction = JournalScrollDirection()
        var held: [NSEvent] = []
    }

    /// The mouse button is down on a row; once the pointer has moved, it drags the row.
    struct Press {

        let row: JournalAxisRowView
        let start: NSPoint
        /// Where the pointer dragged the row to so far.
        var last: CGFloat
        var isDragging = false
        var samples = JournalSpeedSamples()
    }

    // MARK: - NSView
    override var isFlipped: Bool { true }
    override var acceptsFirstResponder: Bool { true }
    override var focusRingType: NSFocusRingType {
        get { .none }
        set {}
    }
    override var mouseDownCanMoveWindow: Bool { false }
    override var intrinsicContentSize: NSSize {
        NSSize(width: NSView.noIntrinsicMetric, height: JournalAxisLayout.height)
    }

    isolated deinit {
        link?.invalidate()
        restTimer?.invalidate()
    }

    override func layout() {
        super.layout()
        var top: CGFloat = 0
        for row in rowViews {
            row.frame = CGRect(x: 0, y: top, width: bounds.width, height: row.kind.rowHeight)
            top += row.kind.rowHeight + JournalAxisLayout.rowSpacing
        }
        guard bounds.width != laidOutWidth, bounds.width > 0 else { return }
        laidOutWidth = bounds.width
        stopMotion()
        place(at: cursor ?? anchor)
    }

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        monitor.watch(window) { [weak self] event in self?.takes(event) ?? false }
    }

    // MARK: - Update
    /// Takes what the diary shows. A new selection moves the axis to it.
    func update(rows: [JournalAxisRow], selection newSelection: JournalSelection, today newToday: String) {
        let newSignatures = rows.map(JournalAxisRowSignature.init(row:))
        let selectionChanged = newSelection != selection
        guard newSignatures != signatures || selectionChanged || newToday != today else { return }
        let isFirst = signatures.isEmpty
        selection = newSelection
        today = newToday
        apply(rows, signatures: newSignatures)
        if selectionChanged && !isFirst { animate(to: anchor) }
    }

    private func apply(_ rows: [JournalAxisRow], signatures newSignatures: [JournalAxisRowSignature]) {
        let isNewWindow = signatures.count != newSignatures.count
            || !zip(signatures, newSignatures).allSatisfy { $0.hasWindow(of: $1) }
        // A move under way goes on from where it is drawn once the new windows are in place.
        let resumed = isNewWindow ? motion?.target : nil
        if isNewWindow {
            catchMotion()
            askedAround = nil
        }
        if rowViews.map(\.kind) != rows.map(\.kind) {
            rowViews.forEach { $0.removeFromSuperview() }
            rowViews = rows.map { JournalAxisRowView(kind: $0.kind) }
            rowViews.forEach(addSubview)
            laidOutWidth = 0
            needsLayout = true
        }
        signatures = newSignatures
        for (view, row) in zip(rowViews, rows) {
            view.load(
                row, selection: selection, today: today, isNewWindow: isNewWindow, animated: !reducesMotion
            )
        }
        guard isNewWindow, laidOutWidth > 0 else { return }
        let isInside = cursor.map { cursorRange?.contains($0) ?? false } ?? false
        place(at: isInside ? cursor ?? anchor : anchor)
        if let resumed { animate(to: resumed) }
    }

    // MARK: - Moments
    /// The moment the axis rests on for the selection.
    var anchor: Double { middle(of: selection) }

    /// The middle of a period.
    private func middle(of selection: JournalSelection) -> Double {
        guard let start = JournalDay.epochDay(selection.start) else { return 0 }
        guard let row = rowViews.first(where: { $0.kind == selection.kind }), !row.cells.isEmpty else {
            return start + 0.5
        }
        return row.track.middle(of: row.track.index(at: start))
    }

    /// Where every row has periods under the cursor.
    var cursorRange: ClosedRange<Double>? {
        let bounds = rowViews.compactMap(\.track.bounds)
        guard let lower = bounds.map(\.lowerBound).max(), let upper = bounds.map(\.upperBound).min(), lower < upper
        else { return nil }
        return lower...upper
    }

    /// Moves the axis to `selection`; one outside the windows brings its own once it is selected.
    func center(on selection: JournalSelection) {
        guard let start = JournalDay.epochDay(selection.start), cursorRange?.contains(start) == true else { return }
        animate(to: middle(of: selection))
    }

    func clamped(_ moment: Double) -> Double {
        guard let range = cursorRange else { return moment }
        return min(max(moment, range.lowerBound), range.upperBound)
    }

    /// Puts every row on `moment` at once.
    func place(at moment: Double) {
        cursor = moment
        for row in rowViews { row.place(at: row.track.position(of: moment) * row.kind.cellWidth) }
    }

    // MARK: - Accessibility
    override func accessibilityChildren() -> [Any]? {
        var current: [String: JournalAxisElement] = [:]
        let children = rowViews.flatMap { row in
            row.cellsInView.map { cell, frame in
                let element = elements[cell.identifier] ?? JournalAxisElement(axis: self)
                element.show(cell, frame: convert(frame, from: row))
                current[cell.identifier] = element
                return element
            }
        }
        elements = current
        return children
    }

    override func isAccessibilityElement() -> Bool { true }

    override func accessibilityRole() -> NSAccessibility.Role? { .group }

    override func accessibilityLabel() -> String? { String(localized: "journal.axis.label", bundle: .module) }

    override func accessibilityIdentifier() -> String { MacJournalIdentifiers.axis }
}

// MARK: - Protocol conformance
extension JournalAxisNSView: MacVimScope {

    /// `h` and `l` turn to the period beside, `k` and `j` go a level up and down until there is none.
    func vimMove(_ direction: MacVimDirection) -> Bool { onVimMove(direction) }
}

/// One period of the axis for accessibility: its full name, whether it is selected, and a press that selects it.
@MainActor
final class JournalAxisElement: NSAccessibilityElement {

    // MARK: - Properties
    private weak var axis: JournalAxisNSView?
    private var cell: JournalAxisCell?
    private var frame = CGRect.zero

    // MARK: - Init
    init(axis: JournalAxisNSView) {
        self.axis = axis
        super.init()
        setAccessibilityParent(axis)
        setAccessibilityRole(.button)
        setAccessibilityEnabled(true)
    }

    func show(_ cell: JournalAxisCell, frame: CGRect) {
        self.cell = cell
        self.frame = frame
        setAccessibilityLabel(JournalDates.title(of: cell.selection))
        setAccessibilityIdentifier(cell.identifier)
        setAccessibilitySelected(cell.current)
        setAccessibilityValue(cell.today ? String(localized: "journal.today", bundle: .module) : nil)
    }

    // MARK: - NSAccessibility
    override func accessibilityFrame() -> NSRect {
        axis.map { NSAccessibility.screenRect(fromView: $0, rect: frame) } ?? .zero
    }

    override func accessibilityPerformPress() -> Bool {
        guard let axis, let cell else { return false }
        axis.onSelect(cell, [])
        return true
    }
}

/// The measures the axis is laid out with.
enum JournalAxisLayout {

    static let rowSpacing: CGFloat = 3
    /// The widest the axis grows: a wide window shows more periods, but not a line of them from edge to edge.
    static let maxWidth: CGFloat = 1_000

    static var height: CGFloat {
        let kinds = JournalPeriodKind.axisLevels
        return kinds.reduce(0) { $0 + $1.rowHeight } + CGFloat(kinds.count - 1) * rowSpacing
    }
}
