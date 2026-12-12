import SwiftUI

/// The layout every pager shares.
enum CalendarPagerLayout {

    /// Pages on each side of the anchor; the pager recenters when it rests too near the last one. So many that a person
    /// practically never swipes that far: a recenter lays every page out again under a scroll the system keeps where
    /// it was, which a swipe that follows at once would read in the old layout.
    static let pagesAround = 1000
}

/// The horizontal scroll of a `CalendarPager`, which owns where the scroll is. A move the pager asks for is played
/// frame by frame along its curve, the scroll set to each frame's place, so the pages sit where they are drawn
/// throughout; a finger that starts a drag during a move catches the pages where they are. The scroll's place lives
/// here, so that the frames of a move redraw only this view and none of the pages, which it holds as they are.
struct CalendarPagerScroll<Content: View>: View {

    // MARK: - Dependencies
    /// The move to play: a new one replaces the one under way.
    let move: CalendarPagerMove?
    let isEnabled: Bool
    let tracker: CalendarPagerTracker
    /// The finger lifted on the page at this index, having moved the pages at this speed in points a second.
    let onLift: @MainActor @Sendable (_ page: Int, _ speed: CGFloat) -> Void
    let onPhase: (ScrollPhase) -> Void
    let onOffset: (CGFloat) -> Void
    let onWidth: (CGFloat) -> Void
    /// The move came to its end, or a finger caught it, with the pages then at rest or under the finger.
    let onMoveEnd: (_ move: CalendarPagerMove, _ isCaught: Bool) -> Void
    /// The last finger lifted after it caught a move under way: if it dragged the pages, the lift decides as any other;
    /// if it did not, the pages were left where the move had them.
    let onRelease: () -> Void
    let content: Content

    // MARK: - State
    /// Starts on the anchor's page: a scroll that starts at its first page and is moved to the anchor's once it has a
    /// width is drawn at the first page for a frame, and the system may bring it back there.
    @State private var position = ScrollPosition(id: CalendarPagerLayout.pagesAround, anchor: .leading)
    @State private var motion: Motion? {
        didSet { tracker.isPlaying = motion != nil }
    }
    #if os(iOS)
    /// Plays the moves with Core Animation once the scroll view is found.
    @State private var mover = CalendarPagerMover()
    #endif

    // MARK: - Body
    var body: some View {
        ScrollView(.horizontal) {
            #if os(iOS)
            content.background { CalendarPagerScrollFinder(mover: mover, tracker: tracker) }
            #else
            content
            #endif
        }
        .scrollTargetBehavior(OnePagePaging(tracker: tracker, onLift: onLift))
        .scrollIndicators(.hidden)
        .scrollPosition($position)
        .scrollDisabled(!isEnabled)
        .onScrollPhaseChange { _, phase in
            if phase == .interacting, let caught = motion {
                motion = nil
                onMoveEnd(caught.move, true)
            }
            onPhase(phase)
        }
        .onScrollGeometryChange(for: CGFloat.self, of: { $0.contentOffset.x }, action: { _, new in
            tracker.offset = new
            // A move Core Animation plays tells where the pages are drawn itself, each frame.
            if !isMoverPlaying { onOffset(new) }
        })
        .onScrollGeometryChange(for: CGFloat.self, of: { $0.containerSize.width }, action: { _, new in
            onWidth(new)
        })
        .background {
            if motion != nil, !isMoverPlaying {
                TimelineView(.animation) { context in
                    Color.clear
                        .onChange(of: context.date, initial: true) { _, date in step(at: date) }
                }
            }
        }
        .onChange(of: move?.id, initial: true) { start(move) }
        #if os(iOS)
        .onAppear {
            mover.onRelease = { onRelease() }
            mover.onFrame = { onOffset($0) }
            mover.onCatch = {
                guard let caught = motion else { return }
                motion = nil
                onMoveEnd(caught.move, true)
            }
        }
        #endif
    }
}

// MARK: - Private
private extension CalendarPagerScroll {

    /// A move under way: where it set off from, when, and the move.
    struct Motion {
        let move: CalendarPagerMove
        let origin: CGFloat
        let start: Date
        /// Played by Core Animation rather than frame by frame.
        var isAnimated = false
    }

    func start(_ move: CalendarPagerMove?) {
        guard let move else { return }
        // A move that replaces one Core Animation plays sets off from where the pages are drawn.
        #if os(iOS)
        let origin = mover.drawnOffset ?? mover.restingOffset ?? tracker.offset
        #else
        let origin = tracker.offset
        #endif
        if let replaced = motion, replaced.move.id != move.id {
            motion = nil
            onMoveEnd(replaced.move, true)
        }
        guard let curve = move.curve, abs(move.target - origin) > 0.25 else {
            #if os(iOS)
            mover.stop()
            #endif
            position.scrollTo(x: move.target)
            onMoveEnd(move, false)
            return
        }
        motion = Motion(move: move, origin: origin, start: .now)
        #if os(iOS)
        if mover.isAttached {
            motion?.isAnimated = true
            // The scroll's place is set where the move ends, for SwiftUI to keep, and the layer is carried there.
            position.scrollTo(x: move.target)
            mover.play(from: origin, to: move.target, along: curve) {
                guard motion?.move.id == move.id else { return }
                motion = nil
                onMoveEnd(move, false)
            }
        }
        #endif
    }

    /// Whether Core Animation plays the move under way, rather than the frames of a timeline.
    var isMoverPlaying: Bool {
        motion?.isAnimated == true
    }

    /// Sets the scroll to where the move has the pages at `date`, and ends the move once its curve is over.
    func step(at date: Date) {
        guard let motion, let curve = motion.move.curve else { return }
        let way = motion.move.target - motion.origin
        if let progress = curve.progress(at: date.timeIntervalSince(motion.start)) {
            position.scrollTo(x: motion.origin + way * CGFloat(progress))
        } else {
            position.scrollTo(x: motion.move.target)
            self.motion = nil
            onMoveEnd(motion.move, false)
        }
    }
}

/// A move of a pager's scroll to `target`, an offset in points: played along `curve`, or at once without one.
struct CalendarPagerMove {

    let id: Int
    let target: CGFloat
    let curve: (any CalendarPageCurve)?
}

/// Paging that settles at most one page away from where the swipe started: the page the swipe would come to rest
/// on, rounded, and clamped to the neighbouring pages. When a finger lifts, the scroll stops where it is and the page
/// and the speed the finger left the pages at, in points a second, are reported at once, for the pager to move to; a
/// scroll the pager makes itself settles on its page as usual.
private struct OnePagePaging: ScrollTargetBehavior {

    let tracker: CalendarPagerTracker
    let onLift: @MainActor @Sendable (_ page: Int, _ speed: CGFloat) -> Void

    func updateTarget(_ target: inout ScrollTarget, context: TargetContext) {
        let width = context.containerSize.width
        guard width > 0, !tracker.isPlaying else { return }
        let start = (context.originalTarget.rect.minX / width).rounded()
        let proposed = target.rect.minX / width
        let isProgrammatic = context.velocity == .zero && abs(proposed - start) > 1.5
        let page = isProgrammatic ? proposed.rounded() : start + min(max((proposed - start).rounded(), -1), 1)
        target.rect.origin.x = page * width
        // The scroll also asks as a drag begins, before anything moved; only a lift decides.
        let hasMoved = context.velocity != .zero || proposed != start
        guard hasMoved, tracker.takeDrag() else { return }
        // The pages stop where the finger left them; the pager moves them on.
        target.rect.origin.x = tracker.liveOffset() ?? tracker.offset
        // The scroll gives its speed in points a millisecond.
        let speed = context.velocity.dx * 1000
        let report = onLift
        Task { @MainActor in report(Int(page), speed) }
    }
}
