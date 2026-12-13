#if os(iOS)
import SwiftUI

/// Plays a move of a pager's scroll with Core Animation on iOS: the scroll is set to the move's target at once and
/// its layer is carried there along the move's curve, sampled into a keyframe animation that runs in the render
/// server, at the display's rate, whatever the main thread is doing. SwiftUI can only set a scroll's place frame by
/// frame from the main thread, and gives a scroll no layer to animate, which is why this reaches the scroll view.
///
/// A touch on the pages while they move catches them where they are drawn, as a system scroll view's do. While a
/// move runs, `onFrame` is told each frame where the pages are drawn, for what rides with them.
@MainActor
final class CalendarPagerMover {

    // MARK: - Properties
    /// The scroll view the pager's pages are laid out in, once found.
    private weak var scrollView: UIScrollView?
    private var catcher: TouchCatcher?
    private var link: CADisplayLink?
    private var playing: Playing?
    /// Counts the moves played, so the completion of one that was replaced never ends the one that replaced it.
    private var generation = 0
    var onFrame: ((CGFloat) -> Void)?
    /// A touch caught the move under way, the pages resting where they were drawn.
    var onCatch: (() -> Void)?
    /// The finger that caught a move lifted.
    var onRelease: (() -> Void)?
    private var isCaughtTouch = false

    var isAttached: Bool { scrollView != nil }

    /// Where a move under way draws the pages now; `nil` when none runs.
    var drawnOffset: CGFloat? {
        guard playing != nil, let scrollView else { return nil }
        return scrollView.layer.presentation()?.bounds.origin.x
    }

    /// Where the scroll view's contents are, resting or not; `nil` before it is found.
    var restingOffset: CGFloat? { scrollView?.contentOffset.x }

    // MARK: - Methods
    func attach(_ scrollView: UIScrollView) {
        guard scrollView !== self.scrollView else { return }
        if let catcher { catcher.view?.removeGestureRecognizer(catcher) }
        self.scrollView = scrollView
        let catcher = TouchCatcher(
            onTouch: { [weak self] in self?.catchMove() },
            onLift: { [weak self] in self?.liftCatchingTouch() }
        )
        scrollView.addGestureRecognizer(catcher)
        self.catcher = catcher
    }

    /// Carries the pages from `origin` to `target` along `curve`; `completion` runs when they rest there, unless a
    /// touch or another move ended the move before.
    func play(
        from origin: CGFloat,
        to target: CGFloat,
        along curve: any CalendarPageCurve,
        completion: @escaping () -> Void
    ) {
        guard let scrollView else { return }
        stop()
        let (values, duration) = Self.samples(from: origin, to: target, along: curve)
        let animation = CAKeyframeAnimation(keyPath: "bounds.origin.x")
        animation.values = values
        animation.duration = duration
        animation.calculationMode = .linear
        animation.preferredFrameRateRange = CAFrameRateRange(minimum: 80, maximum: 120, preferred: 120)
        generation += 1
        let id = generation
        playing = Playing(id: id, completion: completion)
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        CATransaction.setCompletionBlock { [weak self] in self?.finish(id) }
        scrollView.contentOffset.x = target
        scrollView.layer.add(animation, forKey: Self.key)
        CATransaction.commit()
        let link = CADisplayLink(target: Frame(mover: self), selector: #selector(Frame.tick(_:)))
        link.preferredFrameRateRange = CAFrameRateRange(minimum: 80, maximum: 120, preferred: 120)
        link.add(to: .main, forMode: .common)
        self.link = link
    }
}

// MARK: - Stopping
extension CalendarPagerMover {

    /// Ends the move under way, leaving the scroll where it is set.
    func stop() {
        link?.invalidate()
        link = nil
        playing = nil
        scrollView?.layer.removeAnimation(forKey: Self.key)
    }
}

// MARK: - Private
private extension CalendarPagerMover {

    static let key = "calendarPagerMove"
    /// How often a curve is sampled: twice the display's highest rate, so the samples are joined by straight lines
    /// no frame can tell from the curve.
    static let samplesPerSecond: Double = 240

    struct Playing {
        let id: Int
        let completion: () -> Void
    }

    static func samples(
        from origin: CGFloat,
        to target: CGFloat,
        along curve: any CalendarPageCurve
    ) -> ([CGFloat], Double) {
        var values: [CGFloat] = []
        var time: TimeInterval = 0
        while let progress = curve.progress(at: time), time < 2 {
            values.append(origin + (target - origin) * CGFloat(progress))
            time += 1 / samplesPerSecond
        }
        values.append(target)
        return (values, Double(values.count - 1) / samplesPerSecond)
    }

    func tick() {
        guard let scrollView else { return }
        let drawn = scrollView.layer.presentation()?.bounds.origin.x ?? scrollView.contentOffset.x
        onFrame?(drawn)
    }

    func finish(_ id: Int) {
        guard let playing, playing.id == id else { return }
        stop()
        if let scrollView { onFrame?(scrollView.contentOffset.x) }
        playing.completion()
    }

    func catchMove() {
        guard playing != nil, let scrollView else { return }
        let drawn = scrollView.layer.presentation()?.bounds.origin.x ?? scrollView.contentOffset.x
        stop()
        scrollView.contentOffset.x = drawn
        isCaughtTouch = true
        onFrame?(drawn)
        onCatch?()
    }

    /// Every finger is up: a finger that caught the pages tells, for the pages to go on from where it left them.
    func liftCatchingTouch() {
        guard isCaughtTouch else { return }
        isCaughtTouch = false
        onRelease?()
    }

    /// The display link's target, which holds the mover weakly, as a display link holds its target strongly.
    @MainActor
    final class Frame: NSObject {

        weak var mover: CalendarPagerMover?

        init(mover: CalendarPagerMover) {
            self.mover = mover
        }

        /// Moves the pages on; a display link whose mover is gone takes itself off the run loop, which holds it.
        @objc
        func tick(_ link: CADisplayLink) {
            guard let mover else { return link.invalidate() }
            mover.tick()
        }
    }

    /// Tells of every touch that comes down on the scroll and of the last one to lift, and recognizes nothing, so every
    /// other gesture goes on.
    final class TouchCatcher: UIGestureRecognizer, UIGestureRecognizerDelegate {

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
}

/// Finds the scroll view it is laid out in, once it is in a window, and hands it to `mover`. It takes no touches.
struct CalendarPagerScrollFinder: UIViewRepresentable {

    let mover: CalendarPagerMover
    let tracker: CalendarPagerTracker

    func makeUIView(context: Context) -> FinderView {
        FinderView(mover: mover, tracker: tracker)
    }

    func updateUIView(_ view: FinderView, context: Context) {}

    /// The callbacks hold the pager, which holds the mover, so they are dropped with the finder.
    static func dismantleUIView(_ view: FinderView, coordinator: ()) {
        view.mover.onFrame = nil
        view.mover.onCatch = nil
    }

    final class FinderView: UIView {

        let mover: CalendarPagerMover
        private let tracker: CalendarPagerTracker

        init(mover: CalendarPagerMover, tracker: CalendarPagerTracker) {
            self.mover = mover
            self.tracker = tracker
            super.init(frame: .zero)
            isUserInteractionEnabled = false
        }

        @available(*, unavailable)
        required init?(coder: NSCoder) { nil }

        override func didMoveToWindow() {
            super.didMoveToWindow()
            var view = superview
            while let current = view, !(current is UIScrollView) { view = current.superview }
            if let scrollView = view as? UIScrollView {
                mover.attach(scrollView)
                tracker.liveOffsetSource = { [weak scrollView] in scrollView?.contentOffset.x }
            }
        }
    }
}
#endif
