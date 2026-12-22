import AppKit
import CoreKit

/// One row of the axis: its periods side by side, of which the point `offset` is in the middle of the row. Only the
/// periods in view have a face; moving the row hands the faces that left to the periods that come. The axis moves the
/// row and takes its events.
@MainActor
final class JournalAxisRowView: NSView {

    // MARK: - Properties
    let kind: JournalPeriodKind
    private(set) var cells: [JournalAxisCell] = []
    private(set) var track = JournalAxisTrack(row: JournalAxisRow(kind: .day, cells: []))
    private(set) var offset: CGFloat = 0
    /// Holds the periods; its place is the row's scroll.
    private let strip = CALayer()
    private(set) var shown: [Int: JournalAxisCellFace] = [:]
    private var spare: [JournalAxisCellFace] = []
    private var hovered: Int?
    private var selection: JournalSelection?
    private var today = ""

    // MARK: - Init
    init(kind: JournalPeriodKind) {
        self.kind = kind
        super.init(frame: .zero)
        wantsLayer = true
        layer?.addSublayer(strip)
        layer?.mask = Self.fadeMask()
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { nil }

    /// The periods fade out at both ends of the row.
    private static func fadeMask() -> CAGradientLayer {
        let mask = CAGradientLayer()
        mask.colors = [NSColor.clear, .black, .black, .clear].map(\.cgColor)
        mask.locations = [0, fade, 1 - fade, 1].map { NSNumber(value: Double($0)) }
        mask.startPoint = CGPoint(x: 0, y: 0.5)
        mask.endPoint = CGPoint(x: 1, y: 0.5)
        return mask
    }

    // MARK: - NSView
    override var isFlipped: Bool { true }

    /// The axis takes the events of its rows.
    override func hitTest(_ point: NSPoint) -> NSView? { nil }

    override func layout() {
        super.layout()
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        layer?.mask?.frame = bounds
        CATransaction.commit()
    }

    override func viewDidChangeEffectiveAppearance() {
        super.viewDidChangeEffectiveAppearance()
        refreshStyles()
    }

    override func viewDidChangeBackingProperties() {
        super.viewDidChangeBackingProperties()
        refreshStyles()
    }

    private func refreshStyles() {
        // One that waits for a period could get the one it showed last and keep the old colors.
        spare = []
        effectiveAppearance.performAsCurrentDrawingAppearance {
            for face in shown.values {
                face.layer.contentsScale = scale
                face.refreshStyle()
            }
        }
    }

    private var scale: CGFloat { window?.backingScaleFactor ?? 2 }

    // MARK: - Content
    /// Takes the periods of `row`. With a window other than before every face is given its period again; otherwise
    /// only the periods that changed are, and with `animated` a period that turned selected animates to it.
    func load(
        _ row: JournalAxisRow,
        selection: JournalSelection,
        today: String,
        isNewWindow: Bool,
        animated: Bool
    ) {
        cells = row.cells
        self.selection = selection
        self.today = today
        if isNewWindow {
            track = JournalAxisTrack(row: row)
            recycleAll()
        }
        refreshCells(at: offset, animated: animated && !isNewWindow)
    }

    /// The period at `index`. The row of years goes on past its window, which on a wide axis would leave it short
    /// beside the rows under it.
    func cell(at index: Int) -> JournalAxisCell? {
        if cells.indices.contains(index) { return cells[index] }
        guard kind == .year, let first = cells.first else { return nil }
        let year = first.year + index
        guard (1...9_999).contains(year) else { return nil }
        let start = String(format: "%04d-01-01", year)
        let isSelected = selection == JournalSelection(kind: .year, start: start)
        return JournalAxisCell(
            kind: .year,
            start: start,
            year: year,
            quarter: 1,
            month: 1,
            day: 1,
            weekday: 1,
            onPath: isSelected,
            current: isSelected,
            today: today.hasPrefix(start.prefix(4))
        )
    }

    // MARK: - Moving
    /// Puts the row on `offset` at once.
    func place(at offset: CGFloat) {
        self.offset = offset
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        strip.position.x = bounds.midX - offset
        CATransaction.commit()
        refreshCells(at: offset)
    }

    /// The offset the row is drawn at, a move under way included.
    var drawnOffset: CGFloat {
        guard strip.animation(forKey: Self.move) != nil, let drawn = strip.presentation() else { return offset }
        return bounds.midX - drawn.position.x
    }

    /// Plays the row through `offsets`, evenly spread over `duration`, and leaves it on the last of them. The render
    /// server plays it, whatever the main thread is doing.
    func play(_ offsets: [CGFloat], duration: CFTimeInterval) {
        guard let last = offsets.last else { return }
        offset = last
        let middle = bounds.midX
        strip.position.x = middle - last
        let animation = CAKeyframeAnimation(keyPath: "position.x")
        animation.values = offsets.map { middle - $0 }
        animation.duration = duration
        animation.calculationMode = .linear
        animation.preferredFrameRateRange = CAFrameRateRange(minimum: 60, maximum: 120, preferred: 120)
        strip.add(animation, forKey: Self.move)
    }

    func stopPlaying() { strip.removeAnimation(forKey: Self.move) }

    // MARK: - Cells
    /// Gives a face to every period in view around `offset` and takes the faces of the ones that are not.
    func refreshCells(at offset: CGFloat, animated: Bool = false) {
        guard !cells.isEmpty, bounds.width > 0 else { return recycleAll() }
        let half = bounds.width / 2
        let first = Int(((offset - half) / kind.cellWidth).rounded(.down)) - Self.margin
        let last = Int(((offset + half) / kind.cellWidth).rounded(.up)) + Self.margin
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        effectiveAppearance.performAsCurrentDrawingAppearance {
            for index in shown.keys.filter({ $0 < first || $0 > last }) { recycle(index) }
            for index in first...last {
                guard let cell = cell(at: index) else { continue }
                let face = shown[index] ?? makeFace(at: index)
                face.configure(cell, animated: animated)
            }
        }
        CATransaction.commit()
    }

    private func makeFace(at index: Int) -> JournalAxisCellFace {
        let face = spare.popLast() ?? JournalAxisCellFace()
        face.layer.contentsScale = scale
        face.layer.frame = CGRect(
            x: CGFloat(index) * kind.cellWidth,
            y: 0,
            width: kind.cellWidth,
            height: kind.rowHeight
        )
        strip.addSublayer(face.layer)
        shown[index] = face
        return face
    }

    private func recycle(_ index: Int) {
        guard let face = shown.removeValue(forKey: index) else { return }
        face.setHovered(false)
        face.layer.removeFromSuperlayer()
        spare.append(face)
    }

    private func recycleAll() { shown.keys.forEach(recycle) }

    // MARK: - Pointer
    /// The index of the period at `place` of the row, which may have none there.
    func index(at place: CGFloat) -> Int {
        Int(((offset + place - bounds.midX) / kind.cellWidth).rounded(.down))
    }

    /// Fills the period at `place` faintly; nil for none.
    func hover(at place: CGFloat?) {
        let index = place.map(index(at:))
        if let hovered, hovered != index { shown[hovered]?.setHovered(false) }
        hovered = index
        if let index { shown[index]?.setHovered(true) }
    }

    // MARK: - In view
    /// The periods in view with their frames in the row.
    var cellsInView: [(cell: JournalAxisCell, frame: CGRect)] {
        shown.sorted { $0.key < $1.key }.compactMap { index, face in
            guard let cell = face.cell else { return nil }
            let frame = CGRect(
                x: CGFloat(index) * kind.cellWidth - offset + bounds.midX,
                y: 0,
                width: kind.cellWidth,
                height: bounds.height
            )
            return bounds.contains(CGPoint(x: frame.midX, y: frame.midY)) ? (cell, frame) : nil
        }
    }

    // MARK: - Constants
    private static let move = "journalAxisMove"
    /// The share of the row's width at each end where the periods fade out.
    private static let fade: CGFloat = 0.14
    /// How many periods past the ones in view keep a face, so a fast scroll finds them drawn.
    private static let margin = 2
}
