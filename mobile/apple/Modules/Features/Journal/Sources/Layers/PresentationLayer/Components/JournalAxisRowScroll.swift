#if os(iOS)
import CoreKit
import SwiftUI

/// One row of the axis as a horizontal UIKit scroll view. The periods sit side by side at the row's width each, with
/// half the row's width of room at both ends, so a scroll offset of `x` puts the point `x` of the periods in the
/// middle. Only the periods in view have a view; scrolling hands the views that left to the periods that come.
@MainActor
final class JournalAxisRowScroll: UIScrollView {

    // MARK: - Properties
    let kind: JournalPeriodKind
    private(set) var cells: [JournalAxisCell] = []
    private(set) var track = JournalAxisTrack(row: JournalAxisRow(kind: .day, cells: []))
    private var shown: [Int: JournalAxisCellView] = [:]
    private var spare: [JournalAxisCellView] = []
    /// The period at this index was tapped, or activated by accessibility.
    var onTap: ((Int) -> Void)?
    /// An accessibility scroll asks to move the axis one period this way (`1` later, `-1` earlier).
    var onAccessibilityStep: ((Int) -> Void)?

    var cellWidth: CGFloat { kind.width }

    // MARK: - Init
    init(kind: JournalPeriodKind) {
        self.kind = kind
        super.init(frame: .zero)
        showsHorizontalScrollIndicator = false
        showsVerticalScrollIndicator = false
        bounces = false
        alwaysBounceVertical = false
        isDirectionalLockEnabled = true
        contentInsetAdjustmentBehavior = .never
        clipsToBounds = true
        backgroundColor = .clear
        addGestureRecognizer(UITapGestureRecognizer(target: self, action: #selector(tapped(_:))))
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { nil }

    // MARK: - Content
    /// Takes the periods of `row`. With `isNewWindow` every view is given its period again; otherwise only the
    /// periods that changed are, and a period that turned selected animates to it.
    func load(row: JournalAxisRow, track: JournalAxisTrack, isNewWindow: Bool) {
        cells = row.cells
        self.track = track
        let size = contentSizeForCells()
        if contentSize != size { contentSize = size }
        if isNewWindow { recycleAll() }
        refreshCells(animated: !isNewWindow)
    }

    private func contentSizeForCells() -> CGSize {
        CGSize(width: CGFloat(cells.count) * cellWidth + bounds.width, height: bounds.height)
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        let size = contentSizeForCells()
        if contentSize != size { contentSize = size }
    }

    /// Puts `offset` in the middle without telling a delegate anything it should follow.
    func place(offset: CGFloat) {
        if abs(contentOffset.x - offset) > 0.01 { contentOffset.x = offset }
        refreshCells(offset: offset)
    }

    // MARK: - Cells
    /// Gives a view to every period in view around `offset` (the offset the row is drawn at, the scroll's own when
    /// `nil`), and takes the views of the ones that are not.
    func refreshCells(offset: CGFloat? = nil, animated: Bool = false) {
        guard !cells.isEmpty, bounds.width > 0 else { return recycleAll() }
        let position = offset ?? contentOffset.x
        let width = cellWidth
        let half = bounds.width / 2
        let first = max(0, Int(((position - half) / width).rounded(.down)) - Self.margin)
        let last = min(cells.count - 1, Int(((position + bounds.width - half) / width).rounded(.up)) + Self.margin)
        guard first <= last else { return recycleAll() }
        for index in shown.keys.filter({ $0 < first || $0 > last }) {
            guard let view = shown.removeValue(forKey: index) else { continue }
            view.removeFromSuperview()
            spare.append(view)
        }
        for index in first...last {
            let view = shown[index] ?? makeView(at: index)
            view.frame = CGRect(x: half + CGFloat(index) * width, y: 0, width: width, height: bounds.height)
            view.configure(cells[index], animated: animated)
        }
    }

    private func makeView(at index: Int) -> JournalAxisCellView {
        let view = spare.popLast() ?? JournalAxisCellView()
        view.onActivate = { [weak self, weak view] in
            guard let self, let view, let index = shown.first(where: { $0.value === view })?.key else { return }
            onTap?(index)
        }
        addSubview(view)
        shown[index] = view
        return view
    }

    private func recycleAll() {
        for view in shown.values {
            view.removeFromSuperview()
            spare.append(view)
        }
        shown = [:]
    }

    // MARK: - Touches
    @objc
    private func tapped(_ recognizer: UITapGestureRecognizer) {
        let touched = recognizer.location(in: self).x - bounds.width / 2
        let index = Int((touched / cellWidth).rounded(.down))
        guard cells.indices.contains(index) else { return }
        onTap?(index)
    }

    override func accessibilityScroll(_ direction: UIAccessibilityScrollDirection) -> Bool {
        switch direction {
        case .left, .next: onAccessibilityStep?(1)
        case .right, .previous: onAccessibilityStep?(-1)
        default: return false
        }
        return true
    }

    /// How many periods past the ones in view keep a view, so a fast scroll finds them drawn.
    private static let margin = 2
}

/// Tells of every touch that comes down on a row and of the last one to lift, and recognizes nothing, so every other
/// gesture goes on.
final class JournalAxisTouchCatcher: UIGestureRecognizer, UIGestureRecognizerDelegate {

    private let onTouch: () -> Void
    private let onLift: () -> Void
    private var touchCount = 0

    init(onTouch: @escaping () -> Void, onLift: @escaping () -> Void) {
        self.onTouch = onTouch
        self.onLift = onLift
        super.init(target: nil, action: nil)
        cancelsTouchesInView = false
        delaysTouchesBegan = false
        delaysTouchesEnded = false
        delegate = self
    }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        touchCount += touches.count
        onTouch()
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) {
        lift(touches.count)
    }

    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) {
        lift(touches.count)
    }

    override func reset() {
        touchCount = 0
    }

    private func lift(_ count: Int) {
        touchCount = max(touchCount - count, 0)
        guard touchCount == 0 else { return }
        onLift()
        state = .failed
    }

    func gestureRecognizer(
        _ gestureRecognizer: UIGestureRecognizer,
        shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer
    ) -> Bool {
        true
    }
}
#endif
