import AppKit
import CoreKit

// MARK: - Swipes
extension JournalPagerView {

    /// Takes the scroll events of two fingers that go sideways over the pages, momentum included, and leaves every
    /// other one to the page under the pointer.
    func takes(_ event: NSEvent) -> Bool {
        if event.phase.isEmpty, event.momentumPhase.isEmpty { return turnsWheel(event) }
        if event.phase.contains(.mayBegin) || event.phase.contains(.began) {
            // The fingers that touched the trackpad (`mayBegin`) are the ones that begin to move.
            let isSame = event.phase.contains(.began) && swipe?.isOver == false && swipe?.direction.travel == .zero
            if !isSame { swipe = isOverPages(event) ? touchDown() : nil }
        }
        guard var current = swipe else { return false }
        if event.phase.contains(.cancelled) {
            swipe = nil
            if current.caught { springBack(speed: 0) }
            return false
        }
        if current.isOver {
            // The momentum of a swipe turns nothing.
            return current.direction.verdict == .sideways
        }
        let delta = CGSize(width: event.scrollingDeltaX, height: event.scrollingDeltaY)
        switch current.direction.add(delta) {
        case .undecided:
            guard event.phase.contains(.ended) else {
                if delta != .zero { current.held.append(event) }
                swipe = current
                return delta != .zero
            }
            current.isOver = true
            swipe = current
            if current.caught { springBack(speed: 0) }
            replay(current.held)
            return false
        case .vertical:
            let held = current.held
            let caught = current.caught
            current.held = []
            current.caught = false
            swipe = current
            if caught { springBack(speed: 0) }
            replay(held)
            return false
        case .sideways:
            drag(&current, with: event)
            swipe = current
            return true
        }
    }

    // MARK: - Fingers
    /// The fingers came down: a turn or a spring under way stops where it is drawn and they go on from there.
    private func touchDown() -> Swipe {
        let caught = strip.drawnOffset != .zero
        if caught {
            startMoving()
            refresh()
        }
        return Swipe(start: strip.shift.x, caught: caught)
    }

    private func drag(_ swipe: inout Swipe, with event: NSEvent) {
        let distance = swipe.distance.map { $0 + event.scrollingDeltaX } ?? swipe.direction.travel.width
        if swipe.distance == nil, !swipe.caught { startMoving() }
        swipe.distance = distance
        let offset = min(max(swipe.start + distance, -bounds.width), bounds.width)
        if event.phase.contains(.ended) {
            swipe.isOver = true
            let speed = swipe.samples.speed(at: event.timestamp)
            let steps = swipe.caught
                ? JournalSwipeRule.steps(caught: offset, width: bounds.width, speed: speed)
                : JournalSwipeRule.steps(offset: offset, width: bounds.width, speed: speed)
            if let steps { turn(steps, speed: speed) } else { springBack(speed: speed) }
        } else {
            swipe.samples.add(offset, at: event.timestamp)
            strip.move(to: CGPoint(x: offset, y: 0))
        }
    }

    /// The events held back until the direction was known, for the page they belong to.
    private func replay(_ events: [NSEvent]) {
        for event in events {
            window?.contentView?.superview?.hitTest(event.locationInWindow)?.scrollWheel(with: event)
        }
    }

    // MARK: - Wheel
    /// A mouse wheel turned sideways (or with ⇧) turns one page at a time.
    private func turnsWheel(_ event: NSEvent) -> Bool {
        let isSideways = abs(event.scrollingDeltaX) > abs(event.scrollingDeltaY)
        guard isSideways, !event.hasPreciseScrollingDeltas, isOverPages(event) else { return false }
        if event.timestamp - lastWheelTurn > Self.wheelPause {
            lastWheelTurn = event.timestamp
            turn(event.scrollingDeltaX < 0 ? 1 : -1, speed: 0)
        }
        return true
    }

    private static let wheelPause: TimeInterval = 0.3

    // MARK: - Pointer
    /// Whether the pointer is over a page, not over the axis, and not over a part of the page that scrolls sideways
    /// itself, such as a long line of code.
    private func isOverPages(_ event: NSEvent) -> Bool {
        guard let window, !isHiddenOrHasHiddenAncestor else { return false }
        let point = convert(event.locationInWindow, from: nil)
        guard bounds.contains(point), point.y > topInset else { return false }
        var view = window.contentView?.superview?.hitTest(event.locationInWindow)
        guard view?.isDescendant(of: self) == true else { return false }
        while let current = view, current !== self {
            if let scroll = current as? NSScrollView, let content = scroll.documentView,
               content.frame.width > scroll.contentSize.width + 1 {
                return false
            }
            view = current.superview
        }
        return true
    }

    // MARK: - Page scroll
    /// Scrolls the page in view by an event that came down on the axis over it.
    func scrollPage(_ event: NSEvent) {
        hosts[slots.live].firstScrollView?.scrollWheel(with: event)
    }
}

// MARK: - Scroll view
private extension NSView {

    var firstScrollView: NSScrollView? {
        if let scroll = self as? NSScrollView { return scroll }
        for view in subviews {
            if let scroll = view.firstScrollView { return scroll }
        }
        return nil
    }
}
