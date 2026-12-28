import SwiftUI

/// Pages side by side, the current one in view, that follow a horizontal drag of the finger. The moment the finger
/// lifts decides the turn: past half the width, or a short fast flick, turns to the neighbouring page and never
/// further; anything less springs back. `onTurn` is called right then, and the page settles into place as `settling`
/// says. A `current` set from outside slides in from its side by one page, as the system Calendar's day view does, even
/// when it lies further away: the page beside the one in view shows it for the slide, and the pager moves onto its own
/// page once the slide ends. Being a scroll view, a drag sideways cancels the taps and presses of what the finger
/// started on.
struct CalendarPager<Page: View>: View {

    // MARK: - Dependencies
    let current: String
    /// The key `steps` pages away from `key`.
    let neighbour: (_ key: String, _ steps: Int) -> String
    let isEnabled: Bool
    /// How a page settles once the finger lifts.
    let settling: Settling
    let onTurn: (_ steps: Int) -> Void
    /// Told, as the pages move, which shown pages lie at the leading and the trailing side of the pager's middle and
    /// how far the trailing one has come into view, from 0 to 1.
    let onScroll: ((_ leading: String, _ trailing: String, _ progress: CGFloat) -> Void)?
    @ViewBuilder let page: (String) -> Page

    @Environment(\.calendarLayerVisibility)
    private var visibility

    // MARK: - State
    /// The key the pages are laid out around; moved when the pager rests near either end.
    @State private var anchor: String?
    /// The pages around the anchor, worked out again only when the anchor moves.
    @State private var cache = CalendarKeyCache()
    /// The latest move of the scroll asked for.
    @State private var move: CalendarPagerMove?
    /// What the latest move does once it ends.
    @State private var moveEnd = MoveEnd.nothing
    /// The page a turn decided on, until `current` arrives at it.
    @State private var turnedTo: String?
    @State private var tracker = CalendarPagerTracker()
    @State private var pageWidth: CGFloat = 0
    /// Set while a finger's drag has not been decided yet; only such a drag may turn the page when the scroll rests.
    @State private var isUndecidedDrag = false
    /// Set from the lift of a finger until the page it decided on settles.
    @State private var isSettling = false
    /// Set once the pager first rests on `current`.
    @State private var isPlaced = false
    /// The slide to a `current` set from outside, while it runs.
    @State private var slide: Slide?
    /// Counts the slides through a stand-in that ended. The page that stood in for the slide's target outlives it when
    /// the pages are laid out around another anchor, and was seen to keep the state of an earlier pass: no highlight,
    /// no frames. Every page is therefore made again with the next count.
    @State private var generation = 0
    /// The wait that follows the lift of a finger that caught a move; a later lift replaces it.
    @State private var releaseTask: Task<Void, Never>?

    // MARK: - Init
    /// The pager is laid out around `current` from the start.
    init(
        current: String,
        neighbour: @escaping (_ key: String, _ steps: Int) -> String,
        isEnabled: Bool,
        settling: Settling,
        onTurn: @escaping (_ steps: Int) -> Void,
        onScroll: ((_ leading: String, _ trailing: String, _ progress: CGFloat) -> Void)? = nil,
        @ViewBuilder page: @escaping (String) -> Page
    ) {
        self.current = current
        self.neighbour = neighbour
        self.isEnabled = isEnabled
        self.settling = settling
        self.onTurn = onTurn
        self.onScroll = onScroll
        self.page = page
        _anchor = State(initialValue: current)
    }

    // MARK: - Body
    var body: some View {
        CalendarPagerScroll(
            move: move,
            // A slide through a stand-in runs to its end; the stand-in is no page a finger could turn from.
            isEnabled: isEnabled && slide?.standIn == nil,
            tracker: tracker,
            onLift: { decide(page: $0, speed: $1) },
            onPhase: { phase in
                if phase == .interacting {
                    tracker.isDragging = true
                    isUndecidedDrag = true
                }
                if phase == .idle {
                    tracker.isDragging = false
                    settleOnRest()
                }
            },
            onOffset: { offset in
                placeIfResting()
                reportScroll(at: offset)
            },
            onWidth: { width in
                pageWidth = width
                placeIfResting()
            },
            onMoveEnd: { ended, isCaught in moveEnded(ended, isCaught: isCaught) },
            onRelease: { settleAfterRelease() },
            content: pages
        )
        // Hidden until it rests on `current`: the scroll opens on its first page and is moved to `current` once its
        // width is known, which would otherwise show another week or day for a frame.
        .opacity(isPlaced ? 1 : 0)
        // Shown all the same should it never report resting there.
        .task {
            try? await Task.sleep(for: .seconds(1))
            isPlaced = true
        }
        .onChange(of: current) { old, new in
            if new == turnedTo {
                turnedTo = nil
                return
            }
            turnedTo = nil
            isUndecidedDrag = false
            guard visibility.isShown, isPlaced, pageWidth > 0 else {
                place(on: new)
                return
            }
            slideIn(to: new, from: old)
        }
        // The pages in view change with the layout as well as with the scroll.
        .onChange(of: anchor) { reportScroll() }
        .onChange(of: slide?.count) { reportScroll() }
    }
}

// MARK: - Settling
extension CalendarPager {

    /// How a page settles once the finger lifts.
    enum Settling {
        /// As the system Calendar's day view: a spring that sets off nearly at rest and, after a flick, overshoots.
        case day
        /// As the system Calendar's week strip: the paging of a system scroll view.
        case week
    }
}

// MARK: - Subviews
private extension CalendarPager {

    /// The places are identified by their position rather than by their keys: when the pages are laid out around
    /// another anchor, the place in view keeps its view, and the page it shows keeps its own by its key. Places
    /// identified by keys would all change at once, and the lazy stack could go on showing the view it last laid out
    /// there, which no longer takes any change.
    var pages: some View {
        let keys = keys
        return LazyHStack(spacing: 0) {
            ForEach(keys.indices, id: \.self) { index in
                slot(keys[index])
                    .containerRelativeFrame(.horizontal)
            }
        }
        .scrollTargetLayout()
    }

    /// The page laid out at `key`: during a slide through a stand-in, the stand-in shows the page slid to, and that
    /// page's own place, should it be laid out, stays empty, so that the page is shown once. When the slide ends, the
    /// pages are laid out so that the stand-in's place is the page's own, and the page keeps its view and its state.
    @ViewBuilder
    func slot(_ key: String) -> some View {
        if let slide, slide.standIn != nil, key == slide.target {
            Color.clear
        } else {
            let shown = shownKey(at: key)
            page(shown)
                .id(PageIdentity(key: shown, generation: generation))
        }
    }

    func shownKey(at key: String) -> String {
        guard let slide, key == slide.standIn else { return key }
        return slide.target
    }
}

// MARK: - Private
private extension CalendarPager {

    /// What a move does once it ends.
    enum MoveEnd {
        case nothing
        /// The settling of a finger's turn is over.
        case settle
        /// The slide with this count is over.
        case slide(Int)
    }

    static var pagesAround: Int { CalendarPagerLayout.pagesAround }
    /// How near either end the pager may rest before it recenters.
    static var recenterMargin: Int { 8 }

    var keys: [String] {
        cache.keys(around: anchor ?? current) { center in
            (-Self.pagesAround...Self.pagesAround).map { neighbour(center, $0) }
        }
    }

    /// Asks the scroll to move to `target`, an offset in points, along `curve`, or at once without one.
    func moveScroll(to target: CGFloat, along curve: (any CalendarPageCurve)?, then end: MoveEnd) {
        move = CalendarPagerMove(id: (move?.id ?? 0) + 1, target: target, curve: curve)
        moveEnd = end
    }

    func moveEnded(_ ended: CalendarPagerMove, isCaught: Bool) {
        guard ended.id == move?.id else { return }
        let end = moveEnd
        moveEnd = .nothing
        switch end {
        case .nothing:
            break
        case .settle:
            isSettling = false
        case .slide(let count):
            if count == slide?.count { endSlide() }
        }
        // A move that ran to its end leaves the pages resting at its target, which the scroll reports only later.
        if !isCaught, ended.curve != nil { recenterIfResting(at: ended.target) }
    }

    /// The finger lifted and the turn settles on `page`, counted from the first laid-out page, the finger having
    /// moved the pages at `speed` points a second.
    func decide(page index: Int, speed: CGFloat) {
        tracker.isLiftPending = false
        isUndecidedDrag = false
        let keys = keys
        guard keys.indices.contains(index), pageWidth > 0 else { return }
        let target = keys[index]
        let base = turnedTo ?? current
        if target != base, let from = keys.firstIndex(of: base) {
            turnedTo = target
            onTurn(index - from)
        }
        let goal = CGFloat(index) * pageWidth
        let distance = goal - (tracker.liveOffset() ?? tracker.offset)
        // The speed counts towards the page: positive when the pages already move towards it.
        let towards = distance < 0 ? -speed : speed
        let curve: any CalendarPageCurve = switch settling {
        case .day: CalendarPageSettle(distance: distance, speed: towards)
        case .week: CalendarWeekSettle(distance: distance)
        }
        isSettling = true
        moveScroll(to: goal, along: curve, then: .settle)
    }

    /// When the scroll comes to rest: an undecided drag that left another page in view turns to it; otherwise a
    /// scroll that stopped off the chosen page, cut short by another, slides back onto it.
    func settleOnRest() {
        defer { isUndecidedDrag = false }
        // A pager not placed yet rests where it was laid out, which `placeIfResting` puts right at once.
        guard isPlaced, slide == nil, !isSettling, !tracker.isLiftPending, pageWidth > 0 else { return }
        let keys = keys
        let index = Int((tracker.offset / pageWidth).rounded())
        let base = turnedTo ?? current
        guard keys.indices.contains(index), let from = keys.firstIndex(of: base) else { return }
        if isUndecidedDrag, index != from {
            turnedTo = keys[index]
            onTurn(index - from)
            moveScroll(to: CGFloat(index) * pageWidth, along: CalendarPageSlide(), then: .nothing)
        } else if abs(tracker.offset - CGFloat(from) * pageWidth) > 0.5 {
            moveScroll(to: CGFloat(from) * pageWidth, along: CalendarPageSlide(), then: .nothing)
        } else {
            recenterIfResting(at: tracker.offset)
        }
    }

    /// A finger that caught a move under way has lifted. Had it dragged the pages, the lift is decided as any other, or
    /// the scroll's rest settles it; one that only touched them left the pages where the move had them, between two
    /// pages, with nothing to move them on, so they slide to the page they were bound for.
    func settleAfterRelease() {
        releaseTask?.cancel()
        releaseTask = Task { @MainActor in
            // The lift of a drag reaches the pager on the next turn; whatever it left is settled by it.
            do { try await Task.sleep(for: .milliseconds(60)) } catch { return }
            guard isPlaced, slide == nil, !isSettling, !isUndecidedDrag, !tracker.isDragging,
                !tracker.isLiftPending, !tracker.isPlaying, pageWidth > 0 else { return }
            let keys = keys
            let base = turnedTo ?? current
            guard let from = keys.firstIndex(of: base) else { return }
            let offset = tracker.liveOffset() ?? tracker.offset
            guard abs(offset - CGFloat(from) * pageWidth) > 0.5 else { return }
            moveScroll(to: CGFloat(from) * pageWidth, along: CalendarPageSlide(), then: .nothing)
        }
    }

    /// Slides from the page `old` to the page `new`, set from outside, by one page whichever way it lies: a page not
    /// beside the one the slide sets off from is shown for the slide by its neighbour on that side. A slide that
    /// starts while another runs sets off from where the pages are, towards the same side of the page the first one
    /// set off from.
    func slideIn(to new: String, from old: String) {
        let start = slide?.start ?? old
        let keys = keys
        guard let from = keys.firstIndex(of: start), pageWidth > 0 else {
            place(on: new)
            return
        }
        var standIn: String?
        var index = from
        if new != start {
            if let next = keys.firstIndex(of: new), abs(next - from) == 1 {
                index = next
            } else {
                index = from + (new > start ? 1 : -1)
                guard keys.indices.contains(index) else {
                    place(on: new)
                    return
                }
                standIn = keys[index]
            }
        }
        let count = (slide?.count ?? 0) + 1
        slide = Slide(start: start, target: new, standIn: standIn, count: count)
        isSettling = false
        moveScroll(to: CGFloat(index) * pageWidth, along: CalendarPageSlide(), then: .slide(count))
    }

    /// Ends the slide: the pager moves from the stand-in onto the page's own place, which shows the same.
    func endSlide() {
        guard let ended = slide else { return }
        slide = nil
        // The target takes the stand-in's place, the pages laid out around it so, and the scroll stays where it is: a
        // jump of the scroll as the target's page moves would leave the scroll reporting the place it jumped from.
        if let standIn = ended.standIn, let index = keys.firstIndex(of: standIn) {
            generation += 1
            anchor = neighbour(ended.target, Self.pagesAround - index)
        }
    }

    /// Lays the pages out around `key` and shows it at once.
    func place(on key: String) {
        // The page is shown at once: whatever slide or settling ran is over, and its move, replaced here, never ends.
        slide = nil
        isSettling = false
        anchor = key
        if pageWidth > 0 {
            moveScroll(to: CGFloat(Self.pagesAround) * pageWidth, along: nil, then: .nothing)
        }
    }

    /// Lays the pages out again around the page the pager rests on at `offset`, when it rests near either end, so that
    /// a swipe always finds a page beyond. The scroll moves by as many pages as the pages do, so nothing moves in view.
    func recenterIfResting(at offset: CGFloat) {
        guard isPlaced, slide == nil, !isSettling, !tracker.isDragging, pageWidth > 0 else { return }
        let keys = keys
        let index = Int((offset / pageWidth).rounded())
        guard keys.indices.contains(index), abs(offset - CGFloat(index) * pageWidth) < 0.5,
            abs(index - Self.pagesAround) > Self.pagesAround - Self.recenterMargin else { return }
        place(on: keys[index])
    }

    /// Moves the pager onto `current` once its width is known, by the offset every page of that width lies at (a lazy
    /// stack finds a page by its key only once it has laid it out), and shows it once it rests there.
    func placeIfResting() {
        guard !isPlaced, pageWidth > 0, let index = keys.firstIndex(of: current) else { return }
        let target = CGFloat(index) * pageWidth
        if abs(tracker.offset - target) < 1 {
            isPlaced = true
        } else if move?.target != target {
            moveScroll(to: target, along: nil, then: .nothing)
        }
    }

    /// Tells `onScroll` which shown pages lie about the middle of the pager, the pages drawn at `offset`.
    func reportScroll(at offset: CGFloat? = nil) {
        guard let onScroll, pageWidth > 0 else { return }
        let keys = keys
        let place = (offset ?? tracker.offset) / pageWidth
        let index = Int(place.rounded(.down))
        guard keys.indices.contains(index), keys.indices.contains(index + 1) else { return }
        onScroll(shownKey(at: keys[index]), shownKey(at: keys[index + 1]), place - CGFloat(index))
    }
}

/// A slide to a `current` set from outside: the page it set off from, the page it goes to, the page beside the first
/// that shows the second for the slide when the second lies further away, and which slide it is.
private struct Slide {

    let start: String
    let target: String
    let standIn: String?
    let count: Int
}

/// What a page is known by: its key, and the slide it was made after.
private struct PageIdentity: Hashable {

    let key: String
    let generation: Int
}
