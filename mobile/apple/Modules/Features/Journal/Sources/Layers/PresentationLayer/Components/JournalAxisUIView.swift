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
    var rows: [JournalAxisRow] = []
    var signatures: [JournalAxisRowSignature] = []
    var scrolls: [JournalAxisRowScroll] = []
    var holders: [UIView] = []
    let tracks = JournalAxisTracks()
    var selectionStart = ""
    var selectionKind = JournalPeriodKind.day
    /// The moment in the middle of every row; `nil` until the rows have been placed on the selection.
    var cursor: Double?
    /// The row the finger moves.
    var driver: JournalAxisRowScroll?
    var motion: Motion?
    var link: CADisplayLink?
    var isApplying = false
    var isMoving = false
    var isCaught = false
    var motions = 0
    var laidOutWidth: CGFloat = 0

    /// A move of the rows under way: where it goes, and the animation that plays it.
    struct Motion {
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

    func apply(rows newRows: [JournalAxisRow], signatures newSignatures: [JournalAxisRowSignature]) {
        let kindsChanged = newRows.map(\.kind) != rows.map(\.kind)
        let windowChanged = kindsChanged || newSignatures.count != signatures.count
            || zip(newSignatures, signatures).contains { $0.first != $1.first || $0.count != $1.count }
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

    func rebuildScrolls(for kinds: [JournalPeriodKind]) {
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
    static func fadeMask() -> CAGradientLayer {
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
    var anchor: Double {
        if let row = rows.first(where: { $0.kind == selectionKind }),
           let index = row.cells.firstIndex(where: { $0.start == selectionStart }) {
            return tracks.track(for: row).middle(of: index)
        }
        return (JournalAxisTrack.epochDay(selectionStart) ?? 0) + 0.5
    }

    /// Where every row has periods under the cursor.
    var cursorRange: ClosedRange<Double>? {
        let bounds = scrolls.compactMap(\.track.bounds)
        guard let lower = bounds.map(\.lowerBound).max(), let upper = bounds.map(\.upperBound).min(),
              lower < upper else { return nil }
        return lower...upper
    }

    /// The moment in the middle of the rows as they are drawn now, a move under way included.
    func drawnCursor() -> Double? {
        guard let scroll = scrolls.first else { return nil }
        let drawn = scroll.layer.presentation()?.bounds.origin.x ?? scroll.contentOffset.x
        return scroll.track.moment(at: drawn / scroll.cellWidth)
    }

    /// Puts every row but `driver` under `cursor` at once.
    func place(cursor: Double, except driver: JournalAxisRowScroll?) {
        isApplying = true
        for scroll in scrolls where scroll !== driver {
            scroll.place(offset: scroll.track.position(of: cursor) * scroll.cellWidth)
        }
        isApplying = false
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
