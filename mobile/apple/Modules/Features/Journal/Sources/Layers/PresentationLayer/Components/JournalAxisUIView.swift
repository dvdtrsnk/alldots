#if os(iOS)
import CoreKit
import SwiftUI

/// The time axis in UIKit: three horizontal scroll views, years, months and days, that show the same moment (`cursor`,
/// in days since 1970) in their middles.
///
/// Whichever row the finger scrolls drives the others: every scroll event sets their offsets in the same frame, so no
/// row lags behind another. A move to a period (a tap, Today, a swipe of the page) is a Core Animation keyframe
/// animation of every row's bounds, sampled from one curve of the cursor and played by the render server, so it keeps
/// its frame rate whatever the main thread is doing; a display link only gives the rows the periods they come to. A
/// touch on the rows catches the move where it is drawn, as a system scroll view's does.
///
/// A scroll that comes to rest near the edge of the windows asks for windows around the day it reached (`onMove`); the
/// periods change only then, at rest.
@MainActor
final class JournalAxisUIView: UIView, UIScrollViewDelegate {

    // MARK: - Callbacks
    var onSelect: (JournalAxisCell) -> Void = { _ in }
    var onMove: (String) -> Void = { _ in }
    var onMoving: (Bool) -> Void = { _ in }

    // MARK: - Properties
    private var rows: [JournalAxisRow] = []
    private var signatures: [JournalAxisRowSignature] = []
    private var scrolls: [JournalAxisRowScroll] = []
    private var holders: [UIView] = []
    private let tracks = JournalAxisTracks()
    private var selectionStart = ""
    private var selectionKind = JournalPeriodKind.day
    /// The moment in the middle of every row; `nil` until the rows have been placed on the selection.
    private var cursor: Double?
    /// The row the finger moves.
    private var driver: JournalAxisRowScroll?
    private var motion: Motion?
    private var link: CADisplayLink?
    private var isApplying = false
    private var isMoving = false
    private var isCaught = false
    private var motions = 0
    private var laidOutWidth: CGFloat = 0

    /// A move of the rows under way: where it goes, and the animation that plays it.
    private struct Motion {
        let id: Int
        let target: Double
    }

    // MARK: - Init
    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = .clear
        shouldGroupAccessibilityChildren = true
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { nil }

    // MARK: - Update
    /// Takes what the screen shows: the rows (their windows and which periods stand out) and the selection. A new
    /// selection moves the axis to it.
    func update(rows newRows: [JournalAxisRow], selectionStart start: String, selectionKind kind: JournalPeriodKind) {
        let newSignatures = newRows.map(JournalAxisRowSignature.init(row:))
        let rowsChanged = newSignatures != signatures
        let selectionChanged = start != selectionStart || kind != selectionKind
        guard rowsChanged || selectionChanged else { return }
        let isFirst = rows.isEmpty
        selectionStart = start
        selectionKind = kind
        if rowsChanged { apply(rows: newRows, signatures: newSignatures) }
        if selectionChanged && !isFirst { animate(to: anchor) }
    }

    private func apply(rows newRows: [JournalAxisRow], signatures newSignatures: [JournalAxisRowSignature]) {
        let kindsChanged = newRows.map(\.kind) != rows.map(\.kind)
        let windowChanged = kindsChanged || zip(newSignatures, signatures).contains { $0.first != $1.first || $0.count != $1.count }
            || newSignatures.count != signatures.count
        // A move under way is played again from where it is drawn, once the new windows are in place.
        let resumed = windowChanged ? motion?.target : nil
        let drawn = windowChanged && motion != nil ? drawnCursor() : nil
        if windowChanged { stopMotion() }
        if kindsChanged { rebuildScrolls(for: newRows.map(\.kind)) }
        rows = newRows
        signatures = newSignatures
        for (scroll, row) in zip(scrolls, newRows) {
            scroll.load(row: row, track: tracks.track(for: row), isNewWindow: windowChanged)
        }
        guard windowChanged else { return }
        if let drawn { cursor = drawn }
        if let current = cursor, let range = cursorRange, !range.contains(current) { cursor = anchor }
        if cursor == nil, bounds.width > 0 { cursor = anchor }
        if let cursor { place(cursor: cursor, except: nil) }
        if let resumed { animate(to: resumed) }
    }

    private func rebuildScrolls(for kinds: [JournalPeriodKind]) {
        scrolls.forEach { $0.removeFromSuperview() }
        holders.forEach { $0.removeFromSuperview() }
        scrolls = kinds.map { kind in
            let scroll = JournalAxisRowScroll(kind: kind)
            scroll.delegate = self
            scroll.onTap = { [weak self, weak scroll] index in
                guard let self, let scroll else { return }
                tapped(scroll, at: index)
            }
            scroll.onAccessibilityStep = { [weak self] steps in self?.step(by: steps, in: kind) }
            scroll.addGestureRecognizer(JournalAxisTouchCatcher(
                onTouch: { [weak self] in self?.catchMotion() },
                onLift: { [weak self] in self?.liftCatchingTouch() }
            ))
            return scroll
        }
        holders = scrolls.map { scroll in
            let holder = UIView()
            holder.backgroundColor = .clear
            holder.layer.mask = Self.fadeMask()
            holder.addSubview(scroll)
            addSubview(holder)
            return holder
        }
        laidOutWidth = 0
        setNeedsLayout()
    }

    /// The cells fade out at both edges of a row, as in the design.
    private static func fadeMask() -> CAGradientLayer {
        let mask = CAGradientLayer()
        mask.colors = [UIColor.clear, .black, .black, .clear].map(\.cgColor)
        mask.locations = [0, fade, 1 - fade, 1].map { NSNumber(value: Double($0)) }
        mask.startPoint = CGPoint(x: 0, y: 0.5)
        mask.endPoint = CGPoint(x: 1, y: 0.5)
        return mask
    }

    // MARK: - Layout
    override func layoutSubviews() {
        super.layoutSubviews()
        let kinds = rows.map(\.kind)
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        for (index, holder) in holders.enumerated() {
            holder.frame = CGRect(
                x: 0,
                y: JournalAxisLayout.top(ofRow: index, in: kinds),
                width: bounds.width,
                height: kinds[index].height
            )
            holder.layer.mask?.frame = holder.bounds
            scrolls[index].frame = holder.bounds
        }
        CATransaction.commit()
        guard bounds.width != laidOutWidth, bounds.width > 0 else { return }
        laidOutWidth = bounds.width
        stopMotion()
        let current = cursor ?? anchor
        cursor = current
        place(cursor: current, except: nil)
    }

    // MARK: - Moments
    /// The moment the axis rests on for the selection: the middle of the selected period's cell.
    private var anchor: Double {
        if let row = rows.first(where: { $0.kind == selectionKind }),
           let index = row.cells.firstIndex(where: { $0.start == selectionStart }) {
            return tracks.track(for: row).middle(of: index)
        }
        return (JournalAxisTrack.epochDay(selectionStart) ?? 0) + 0.5
    }

    /// Where every row has periods under the cursor.
    private var cursorRange: ClosedRange<Double>? {
        let bounds = scrolls.compactMap(\.track.bounds)
        guard let lower = bounds.map(\.lowerBound).max(), let upper = bounds.map(\.upperBound).min(),
              lower < upper else { return nil }
        return lower...upper
    }

    /// The moment in the middle of the rows as they are drawn now, a move under way included.
    private func drawnCursor() -> Double? {
        guard let scroll = scrolls.first else { return nil }
        let x = scroll.layer.presentation()?.bounds.origin.x ?? scroll.contentOffset.x
        return scroll.track.moment(at: x / scroll.cellWidth)
    }

    /// Puts every row but `driver` under `cursor` at once.
    private func place(cursor: Double, except driver: JournalAxisRowScroll?) {
        isApplying = true
        for scroll in scrolls where scroll !== driver {
            scroll.place(offset: scroll.track.position(of: cursor) * scroll.cellWidth)
        }
        isApplying = false
    }

    // MARK: - Moving to a period
    /// Scrolls every row, animated by Core Animation, until `target` is in its middle.
    private func animate(to target: Double) {
        guard bounds.width > 0, !scrolls.isEmpty else {
            cursor = target
            return
        }
        if let motion, abs(motion.target - target) < Self.sameTarget { return }
        let start = drawnCursor() ?? cursor ?? target
        stopMotion()
        // The rows rest where the move leaves them; a finger that moves a row now is overridden by the move.
        for scroll in scrolls where scroll.isDecelerating || scroll.isDragging {
            scroll.setContentOffset(scroll.contentOffset, animated: false)
        }
        driver = nil
        let destinations = scrolls.map { $0.track.position(of: target) * $0.cellWidth }
        let isAtTarget = zip(scrolls, destinations).allSatisfy { abs($0.contentOffset.x - $1) < Self.restTolerance }
        guard !isAtTarget else {
            cursor = target
            place(cursor: target, except: nil)
            return rest()
        }
        let curve = Self.curve()
        motions += 1
        let id = motions
        motion = Motion(id: id, target: target)
        setMoving(true)
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        CATransaction.setCompletionBlock { [weak self] in self?.finishMotion(id) }
        isApplying = true
        for (scroll, destination) in zip(scrolls, destinations) {
            let values = curve.map { progress -> CGFloat in
                scroll.track.position(of: start + (target - start) * Double(progress)) * scroll.cellWidth
            }
            scroll.contentOffset.x = destination
            let animation = CAKeyframeAnimation(keyPath: "bounds.origin.x")
            animation.values = values
            animation.duration = Double(values.count - 1) / Self.samplesPerSecond
            animation.calculationMode = .linear
            animation.preferredFrameRateRange = Self.frameRates
            scroll.layer.add(animation, forKey: Self.key)
        }
        isApplying = false
        CATransaction.commit()
        cursor = target
        startLink()
    }

    private func finishMotion(_ id: Int) {
        guard let motion, motion.id == id else { return }
        stopMotion()
        scrolls.forEach { $0.refreshCells() }
        rest()
    }

    /// Ends the move under way, leaving the rows where they are drawn.
    private func stopMotion() {
        link?.invalidate()
        link = nil
        guard motion != nil else { return }
        motion = nil
        isApplying = true
        for scroll in scrolls {
            let drawn = scroll.layer.presentation()?.bounds.origin.x ?? scroll.contentOffset.x
            scroll.layer.removeAnimation(forKey: Self.key)
            scroll.contentOffset.x = drawn
        }
        isApplying = false
    }

    /// A touch on a row catches a move under way where it is drawn.
    private func catchMotion() {
        guard motion != nil else { return }
        stopMotion()
        cursor = drawnCursor() ?? cursor
        isCaught = true
        scrolls.forEach { $0.refreshCells() }
    }

    /// Every finger is up: a touch that caught the move, and moved nothing, leaves the rows at rest.
    private func liftCatchingTouch() {
        guard isCaught else { return }
        isCaught = false
        if driver == nil, motion == nil { rest() }
    }

    // MARK: - Display link
    private func startLink() {
        guard link == nil else { return }
        let link = CADisplayLink(target: Frame(view: self), selector: #selector(Frame.tick(_:)))
        link.preferredFrameRateRange = Self.frameRates
        link.add(to: .main, forMode: .common)
        self.link = link
    }

    /// Gives the rows the periods they come to as the move draws them.
    private func tick() {
        for scroll in scrolls {
            let drawn = scroll.layer.presentation()?.bounds.origin.x ?? scroll.contentOffset.x
            scroll.refreshCells(offset: drawn)
        }
    }

    private final class Frame: NSObject {

        weak var view: JournalAxisUIView?

        init(view: JournalAxisUIView) {
            self.view = view
        }

        /// A display link whose view is gone takes itself off the run loop, which holds it.
        @MainActor
        @objc
        func tick(_ link: CADisplayLink) {
            guard let view else { return link.invalidate() }
            view.tick()
        }
    }

    // MARK: - Taps
    private func tapped(_ scroll: JournalAxisRowScroll, at index: Int) {
        guard scroll.cells.indices.contains(index) else { return }
        let cell = scroll.cells[index]
        // The selection changes first, so the page starts to turn as the axis starts to move.
        onSelect(cell)
        animate(to: scroll.track.middle(of: index))
    }

    /// An accessibility scroll of the row of `kind` moves the axis one period of it.
    private func step(by steps: Int, in kind: JournalPeriodKind) {
        let current = cursor ?? anchor
        var target = current + Double(steps) * kind.typicalSpan
        if let range = cursorRange { target = min(max(target, range.lowerBound), range.upperBound) }
        animate(to: target)
    }

    // MARK: - Rest
    private func setMoving(_ moving: Bool) {
        guard moving != isMoving else { return }
        isMoving = moving
        onMoving(moving)
    }

    /// The axis came to rest: near the edge of the windows, they move around the moment it reached.
    private func rest() {
        driver = nil
        setMoving(false)
        guard let cursor, let range = cursorRange else { return }
        if cursor - range.lowerBound < JournalAxisLayout.edgeDays || range.upperBound - cursor < JournalAxisLayout.edgeDays {
            onMove(JournalAxisTrack.key(cursor))
        }
    }

    // MARK: - UIScrollViewDelegate
    func scrollViewWillBeginDragging(_ scrollView: UIScrollView) {
        guard let scroll = scrollView as? JournalAxisRowScroll else { return }
        if let previous = driver, previous !== scroll, previous.isDecelerating {
            previous.setContentOffset(previous.contentOffset, animated: false)
        }
        driver = scroll
        setMoving(true)
    }

    func scrollViewDidScroll(_ scrollView: UIScrollView) {
        guard !isApplying, let scroll = scrollView as? JournalAxisRowScroll else { return }
        if scroll === driver {
            let moment = scroll.track.moment(at: scroll.contentOffset.x / scroll.cellWidth)
            cursor = moment
            place(cursor: moment, except: scroll)
        }
        scroll.refreshCells()
    }

    func scrollViewDidEndDragging(_ scrollView: UIScrollView, willDecelerate decelerate: Bool) {
        if !decelerate, scrollView === driver { rest() }
    }

    func scrollViewDidEndDecelerating(_ scrollView: UIScrollView) {
        if scrollView === driver { rest() }
    }

    // MARK: - Constants
    private static let key = "journalAxisMove"
    /// The share of a row's width at each edge where the cells fade out.
    private static let fade: CGFloat = 0.14
    /// How often the curve is sampled: twice the display's highest rate, so the samples are joined by straight lines
    /// no frame can tell from the curve.
    private static let samplesPerSecond: Double = 240
    private static let frameRates = CAFrameRateRange(minimum: 80, maximum: 120, preferred: 120)
    /// A move shorter than this, in points, is not animated; a move to a moment this close to the one under way is
    /// the same move.
    private static let restTolerance: CGFloat = 0.5
    private static let sameTarget: Double = 0.0001

    /// The progress of a move from 0 to 1 at every sample: a critically damped spring, as the system's smooth scroll
    /// animation, that settles in about half a second.
    private static func curve() -> [CGFloat] {
        let omega = 14.0
        var values: [CGFloat] = []
        var time = 0.0
        while time < 1.2 {
            let progress = 1 - (1 + omega * time) * exp(-omega * time)
            values.append(CGFloat(progress))
            if 1 - progress < 0.0004 { break }
            time += 1 / samplesPerSecond
        }
        values.append(1)
        return values
    }
}

// MARK: - SwiftUI
/// Hosts the axis in SwiftUI.
struct JournalAxisHost: UIViewRepresentable {

    // MARK: - Dependencies
    let rows: [JournalAxisRow]
    let selectionStart: String
    let selectionKind: JournalPeriodKind
    let onSelect: (JournalAxisCell) -> Void
    let onMove: (String) -> Void
    let onMoving: (Bool) -> Void

    // MARK: - UIViewRepresentable
    func makeUIView(context: Context) -> JournalAxisUIView {
        JournalAxisUIView()
    }

    func updateUIView(_ view: JournalAxisUIView, context: Context) {
        view.onSelect = onSelect
        view.onMove = onMove
        view.onMoving = onMoving
        view.update(rows: rows, selectionStart: selectionStart, selectionKind: selectionKind)
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: JournalAxisUIView, context: Context) -> CGSize? {
        CGSize(width: proposal.width ?? 0, height: JournalAxisLayout.height(of: rows.map(\.kind)))
    }
}
#endif
