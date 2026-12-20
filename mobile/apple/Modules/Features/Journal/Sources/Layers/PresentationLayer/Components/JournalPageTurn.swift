import CoreKit
import DesignSystem
import SwiftUI

/// The diary's pages, turned sideways as the system Calendar turns its days: the page follows the finger, with the
/// period beside it coming in from the side, and when the finger lifts past a third of the width, or after a short fast
/// flick, `onTurn` selects the period one step that way (`1` the next, `-1` the one before) and the two pages move on
/// as one. Anything less springs back. A swipe that starts along the page scrolls it instead, and one on a row of a
/// note with text moves the row: the row's own sideways drag takes the touch first; an empty row leaves it to the page.
/// A period of the same kind picked on the axis turns the page the same way (`request`).
///
/// Three slots of a page lie side by side, before, in and after the view, and keep their identity. The slots beside
/// the view show the periods beside the shown one (`before` and `after`) once they have been read, so a turn to one
/// of them starts at once with its page already drawn. A turn moves all three; the page that leaves keeps its views
/// and the state it showed (its note stays as it was), and the page that comes shows `current` once that shows the
/// period it came to. Once the turn ends the slots take their new places. A period not read yet waits for `current`
/// to show it; until then the page stays as it was. The pager is as tall as the page in view, and at least
/// `minHeight`: a swipe anywhere on the screen below a short page turns it too.
struct JournalPager<Page: View>: View {

    // MARK: - Dependencies
    let current: JournalState
    /// The kind of period the pager shows: a page of another kind is not drawn in it (it waits for its own pager).
    let kind: JournalPeriodKind
    let isEnabled: Bool
    let request: JournalPageTurnRequest?
    let onTurn: (Int) -> JournalSelection?
    var minHeight: CGFloat = 0
    /// A period's page, and whether it is the page in view (the one the person works in).
    @ViewBuilder let page: (JournalState, Bool) -> Page

    // MARK: - State
    #if os(iOS)
    /// Moves the pages with Core Animation: by the finger, or by a turn to a width either way.
    @State private var layer = JournalPagerLayer()
    private var offset: CGFloat {
        get { layer.offset }
        nonmutating set { layer.set(newValue) }
    }
    #else
    /// How far the pages are moved from their places: by the finger, or by a turn to a width either way.
    @State private var offset: CGFloat = 0
    #endif
    @State private var width: CGFloat = 0
    /// The three slots: where each lies, which shows `current`, and what the others keep.
    @State private var slots = JournalPagerSlots()
    /// A turn that waits for `current` to show the period it goes to: until then the page stays as it was.
    @State private var pending: JournalPendingTurn?
    /// The last `request` taken up.
    @State private var handledRequest: Int?
    /// The last moves of the finger, for the speed it lifts at.
    @State private var samples = JournalTurnSamples()
    /// The waits a turn starts: for a page that does not come, and for a new page to be drawn before it moves. Both
    /// end with the pager.
    @State private var waitTask: Task<Void, Never>?
    @State private var moveTask: Task<Void, Never>?
    /// The steps of the turn under way, which a touch that catches it settles.
    @State private var turnSteps: Int?
    /// Where the pages stood when a finger caught a turn, which the finger's drag goes on from, and whether it has
    /// dragged them.
    @State private var caughtOffset: CGFloat?
    @State private var didDrag = false

    // MARK: - Body
    var body: some View {
        pages
        .frame(minHeight: minHeight, alignment: .top)
        .contentShape(.rect)
        .onGeometryChange(for: CGFloat.self, of: { $0.size.width }, action: { width = $0 })
        .sidewaysDrag(in: Self.space, isEnabled: isEnabled && canDragDuringTurn, RowGestureActions(
            changed: { value in
                didDrag = true
                offset = (caughtOffset ?? 0) + value.translation.width
                samples.add(value.translation.width)
            },
            ended: { finish() },
            cancelled: { springBack() }
        ))
        .coordinateSpace(.named(Self.space))
        .onDisappear {
            waitTask?.cancel()
            moveTask?.cancel()
        }
        .onChange(of: current.shown) { _, shown in
            if let pending, shown == pending.target { start(pending) }
            if shown == slots.awaiting { slots.awaiting = nil }
        }
        .onChange(of: request) { _, request in
            guard let request else { return }
            handledRequest = request.id
            wait(for: JournalPendingTurn(
                steps: request.steps,
                target: request.target,
                leaving: request.leaving,
                from: offset,
                speed: 0
            ))
        }
    }

    #if os(iOS)
    /// The pages move as one, drawn by the render server from `layer`; each slot is a hosting controller of its own,
    /// placed by its place.
    private var pages: some View {
        JournalPagerHost(
            layer: layer,
            places: slots.places,
            live: slots.liveSlot,
            onTouch: touchDown,
            onLift: touchUp,
            contents: (0..<3).map(slotView)
        )
    }

    private func slotView(_ slot: Int) -> some View {
        content(of: slot)
            // The page takes the height it needs, not the room the pager's bounds leave: a page with a flexible
            // view (an empty note) would grow to fill them.
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxHeight: .infinity, alignment: .top)
            .allowsHitTesting(slot == slots.liveSlot && slots.turning == nil)
    }
    #else
    private var pages: some View {
        JournalPagerLayout(live: slots.liveSlot) {
            ForEach(0..<3, id: \.self) { slot in
                content(of: slot)
                    // A page moves as one, as a transform of all it draws: a view the page adds while it moves goes
                    // with it.
                    .modifier(JournalSlide(shift: offset + CGFloat(slots.places[slot]) * width))
                    .allowsHitTesting(slot == slots.liveSlot && slots.turning == nil)
                    .accessibilityHidden(slot != slots.liveSlot)
            }
        }
    }
    #endif

    /// A slot's page. Every slot that shows a page shows it in one branch, so a page keeps its views whatever slot
    /// role it takes.
    @ViewBuilder
    private func content(of slot: Int) -> some View {
        if let state = slots.state(of: slot, current: current, held: held), state.shown?.kind == kind {
            page(state, slot == slots.liveSlot)
        } else {
            Color.clear.frame(height: 1)
        }
    }

    /// What the page in view keeps showing before its turn starts: from the moment a turn is asked for, which may
    /// come in the same update as the new period's state.
    private var held: JournalState? {
        if let request, request.id != handledRequest { return request.leaving }
        return pending?.leaving
    }

    // MARK: - Turning
    private func finish() {
        let speed = samples.speed
        samples = JournalTurnSamples()
        let rule = caughtOffset == nil
            ? JournalPagerRules.turn(offset: offset, width: width, speed: speed)
            : JournalPagerRules.turn(caught: offset, width: width, speed: speed)
        caughtOffset = nil
        guard let steps = rule else {
            return springBack()
        }
        let shown = current
        guard let target = onTurn(steps) else { return springBack() }
        wait(for: JournalPendingTurn(steps: steps, target: target, leaving: shown, from: offset, speed: speed))
    }

    /// Starts `turn` at once when the page it goes to is drawn beside the view or `current` shows it, and otherwise
    /// once `current` does. A page that does not come (an error, a slow answer) turns all the same, to what there is.
    private func wait(for turn: JournalPendingTurn) {
        guard width > 0 else { return }
        // Core Animation plays the turn whatever the main thread is doing, so it starts at once and the page that
        // comes fills in once it is read; the other platforms wait for it.
        #if os(iOS)
        return start(turn)
        #else
        if slots.drawn(steps: turn.steps, target: turn.target, current: current, held: held) != nil
            || current.shown == turn.target {
            return start(turn)
        }
        pending = turn
        waitTask?.cancel()
        waitTask = Task { @MainActor in
            try? await Task.sleep(for: Self.waitLimit)
            if !Task.isCancelled, pending?.id == turn.id { start(turn) }
        }
        #endif
    }

    /// The page in view leaves to its side with the state it showed, and the slot on the other side comes in: the two
    /// move as one.
    private func start(_ turn: JournalPendingTurn) {
        pending = nil
        catchTurn()
        let ready = slots.drawn(steps: turn.steps, target: turn.target, current: current, held: held)
        settle()
        guard slots.begin(turn.id, steps: turn.steps, leaving: turn.leaving, ready: ready, target: turn.target) else {
            return
        }
        turnSteps = turn.steps
        #if os(iOS)
        // A page that never comes (an error, no answer) shows what there is after 3 seconds, never a blank one.
        Task { @MainActor in
            try? await Task.sleep(for: .seconds(3))
            if slots.awaiting == turn.target { slots.awaiting = nil }
        }
        #endif
        // The finger's speed carries on into the turn, in shares of the way left a second.
        let target = -CGFloat(turn.steps) * width
        #if os(macOS)
        let way = target - offset
        let velocity = way == 0 ? 0 : turn.speed / way
        #endif
        let move = {
            // Only once the pages have fully come to rest do the slots move: moved while the spring still runs, they
            // would carry the rest of its motion to their new places.
            #if os(iOS)
            layer.animate(to: target, velocity: turn.speed, duration: Self.turnDuration) {
                if slots.turning == turn.id { settle() }
            }
            #else
            withAnimation(
                .interpolatingSpring(duration: Self.turnDuration, bounce: 0, initialVelocity: velocity),
                completionCriteria: .removed
            ) {
                offset = target
            } completion: {
                if slots.turning == turn.id { settle() }
            }
            #endif
        }
        if ready != nil || Self.movesAtOnce { return move() }
        // A page not drawn yet is drawn where it comes from before it moves: views added in the update that animates
        // their page would be put straight where the page ends.
        moveTask?.cancel()
        moveTask = Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(10))
            if !Task.isCancelled, slots.turning == turn.id { move() }
        }
    }

    /// The slots take their places after a turn: the page that came is in view, and the slots beside it show the
    /// periods beside it.
    private func settle() {
        guard slots.turning != nil, width > 0 else { return }
        turnSteps = nil
        let steps = Int((-offset / width).rounded())
        var transaction = Transaction()
        transaction.disablesAnimations = true
        withTransaction(transaction) {
            slots.settle(movedBy: steps)
            #if os(iOS)
            layer.resetOnNextUpdate()
            #else
            offset = 0
            #endif
        }
    }

    private func springBack() {
        samples = JournalTurnSamples()
        caughtOffset = nil
        #if os(iOS)
        layer.animate(to: 0, velocity: 0, duration: Self.turnDuration)
        #else
        withAnimation(.smooth(duration: Self.turnDuration)) { offset = 0 }
        #endif
    }

    // MARK: - Catching a turn
    /// Whether a finger may start a drag: at any time on iOS, where a touch catches a turn under way, and between
    /// turns elsewhere.
    private var canDragDuringTurn: Bool {
        #if os(iOS)
        true
        #else
        slots.turning == nil
        #endif
    }

    /// A finger came down. A turn under way stops where it is drawn and the finger goes on from there, so a swipe
    /// never waits for the page before it to arrive.
    private func touchDown() {
        #if os(iOS)
        if slots.turning != nil {
            catchTurn()
        } else if layer.isAnimating {
            // A spring back under way stops where it is drawn.
            layer.set(layer.drawnOffset)
        } else {
            return
        }
        didDrag = false
        caughtOffset = offset
        #endif
    }

    /// Every finger is up. One that caught a turn and dragged nothing lets the pages go on to the period they were
    /// turning to.
    private func touchUp() {
        guard caughtOffset != nil, !didDrag else { return }
        caughtOffset = nil
        springBack()
    }

    /// Settles a turn under way at the place its pages are drawn: the slots take the places the turn was bringing them
    /// to, and the pages are measured from there.
    private func catchTurn() {
        #if os(iOS)
        guard slots.turning != nil, let steps = turnSteps, width > 0 else { return }
        waitTask?.cancel()
        moveTask?.cancel()
        pending = nil
        turnSteps = nil
        let drawn = layer.drawnOffset
        var transaction = Transaction()
        transaction.disablesAnimations = true
        withTransaction(transaction) {
            slots.settle(movedBy: steps)
            layer.resetOnNextUpdate(to: drawn + CGFloat(steps) * width)
        }
        #endif
    }

    // MARK: - Constants
    private static var space: String { "journal.pageTurn" }
    private static var turnDuration: Double { 0.35 }
    private static var waitLimit: Duration { .milliseconds(800) }
    /// Whether a turn moves without waiting for its page to be drawn.
    private static var movesAtOnce: Bool {
        #if os(iOS)
        true
        #else
        false
        #endif
    }
}
