import AppKit
import CoreKit
import SwiftUI

/// The diary's pages, turned sideways by two fingers on the trackpad as the iPhone turns them by one: the page follows
/// the fingers with the period beside it coming in from the side, and turns or springs back when they lift
/// (`JournalSwipeRule`). A period selected anywhere else (on the axis, with a key, Today) turns the page to its side,
/// and one of another kind moves it up or down.
///
/// Each slot is a hosting view of its own with a page that scrolls by itself. The slots lie on one strip, which the
/// fingers move and a turn plays with a Core Animation spring: the render server draws it whatever the main thread is
/// doing, which is laying out the page that comes. A swipe catches a turn under way and goes on from there.
@MainActor
final class JournalPagerView: NSView {

    // MARK: - Callbacks
    /// Selects the period `1` step on or `-1` step back.
    var onTurn: (Int) -> Void = { _ in }
    /// The page of a slot: its content (nil while it is not read), the slot and whether it is in view.
    var page: (JournalPeriodContent?, Int, Bool) -> AnyView = { _, _, _ in AnyView(EmptyView()) }

    // MARK: - Properties
    var paper: JournalPaper?
    /// How much of the top of the pages the axis covers.
    var topInset: CGFloat = 0
    let strip = JournalPagerStrip()
    let hosts = (0..<3).map { _ in NSHostingView(rootView: AnyView(EmptyView())) }
    var slots = JournalPagerSlots()
    var swipe: Swipe?
    private var state: JournalState?
    private var shown: [JournalSelection?] = [nil, nil, nil]
    private var turns = 0
    /// A swipe turned the page before the diary followed, whose next selection is that turn's.
    private var isAheadOfState = false
    private let monitor = JournalScrollMonitor()
    var lastWheelTurn: TimeInterval = 0

    /// Two fingers on the trackpad over the pages.
    struct Swipe {

        var direction = JournalScrollDirection()
        /// The events held back until the direction is known.
        var held: [NSEvent] = []
        /// Where the strip was when the fingers came down, and whether they caught a turn there.
        var start: CGFloat = 0
        var caught = false
        /// How far they took the page since, once they go sideways.
        var distance: CGFloat?
        var samples = JournalSpeedSamples()
        var isOver = false
    }

    // MARK: - Init
    override init(frame: NSRect) {
        super.init(frame: frame)
        wantsLayer = true
        clipsToBounds = true
        addSubview(strip)
        for host in hosts {
            host.sizingOptions = []
            host.safeAreaRegions = []
            strip.addSubview(host)
        }
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { nil }

    // MARK: - NSView
    override var isFlipped: Bool { true }

    override func layout() {
        super.layout()
        guard strip.frame.size != bounds.size else { return }
        strip.stop()
        slots.settle()
        placeSlots()
    }

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        monitor.watch(window) { [weak self] event in self?.takes(event) ?? false }
    }

    /// Only the page in view is read by accessibility.
    override func accessibilityChildren() -> [Any]? { NSAccessibility.unignoredChildren(from: [hosts[slots.live]]) }

    // MARK: - Update
    func update(_ new: JournalState) {
        let old = state
        state = new
        slots.follow(new)
        if let old, old.selection != new.selection {
            if isAheadOfState {
                isAheadOfState = false
            } else if let way = JournalTurnWay(from: old.selection, to: new.selection),
                      slots.content(of: slots.live, in: old) != nil {
                begin(way, from: old, to: new.selection, speed: 0)
            }
        }
        refresh()
    }

    /// Gives every slot its page.
    private func refresh() {
        guard let state else { return }
        for slot in hosts.indices {
            let content = slots.content(of: slot, in: state)
            if content?.shown != shown[slot] {
                shown[slot] = content?.shown
                paper?.reset(slot)
            }
            hosts[slot].rootView = page(content, slot, slot == slots.live)
        }
    }

    // MARK: - Turning
    /// Turns the page by a swipe that lifted at `speed`: the pages start at once and the diary follows.
    func turn(_ steps: Int, speed: CGFloat) {
        guard let state else { return }
        isAheadOfState = true
        begin(steps > 0 ? .later : .earlier, from: state, to: nil, speed: speed)
        onTurn(steps)
        refresh()
    }

    private func begin(_ way: JournalTurnWay, from old: JournalState, to target: JournalSelection?, speed: CGFloat) {
        finishTurn()
        endEditing()
        slots.begin(way, from: old, to: target)
        paper?.turn(to: slots.live)
        placeSlots(keepingStrip: way.isSideways)
        turns += 1
        let id = turns
        let start = way.start(in: bounds.size)
        strip.play(to: CGPoint(x: -start.x, y: -start.y), speed: speed) { [weak self] in
            guard let self, turns == id else { return }
            settle()
        }
    }

    private func settle() {
        strip.stop()
        slots.settle()
        placeSlots()
        refresh()
    }

    /// Brings the slots of a turn under way to their new places, with the strip where it is drawn, so that the next
    /// move goes on from there. A turn up or down is simply done.
    func finishTurn() {
        turns += 1
        let drawn = strip.drawnOrigin
        strip.stop()
        guard let way = slots.turning else { return strip.setFrameOrigin(drawn) }
        slots.settle()
        placeSlots()
        if way.isSideways { strip.setFrameOrigin(CGPoint(x: drawn.x + CGFloat(way.side) * bounds.width, y: 0)) }
        refresh()
    }

    func springBack(speed: CGFloat) {
        turns += 1
        strip.play(to: .zero, speed: speed) {}
    }

    private func placeSlots(keepingStrip: Bool = false) {
        let way = slots.turning
        for (slot, host) in hosts.enumerated() {
            var origin = CGPoint(x: CGFloat(slots.places[slot]) * bounds.width, y: 0)
            host.isHidden = false
            if let way, !way.isSideways {
                if slot == slots.live {
                    origin = way.start(in: bounds.size)
                } else {
                    host.isHidden = slots.places[slot] != 0
                }
            }
            host.frame = CGRect(origin: origin, size: bounds.size)
        }
        strip.frame = CGRect(origin: keepingStrip ? strip.frame.origin : .zero, size: bounds.size)
    }

    /// A note edited on the page that leaves is no longer the one typed into.
    private func endEditing() {
        guard let window, let focused = window.firstResponder as? NSView, focused.isDescendant(of: strip) else { return }
        window.makeFirstResponder(nil)
    }

    // MARK: - Constants
    static let duration: Double = 0.35
    static let animation = Animation.interpolatingSpring(duration: duration, bounce: 0)
}

/// What the slots of the pager lie on, moved as one.
@MainActor
final class JournalPagerStrip: NSView {

    // MARK: - NSView
    override var isFlipped: Bool { true }

    // MARK: - Moving
    /// Where the strip is drawn now, a move under way included.
    var drawnOrigin: CGPoint {
        guard let layer, layer.animation(forKey: Self.move) != nil, let drawn = layer.presentation() else {
            return frame.origin
        }
        return CGPoint(
            x: frame.origin.x + drawn.position.x - layer.position.x,
            y: frame.origin.y + drawn.position.y - layer.position.y
        )
    }

    /// Moves the strip to `origin` with a spring that does not bounce, starting at `speed` points a second sideways.
    func play(to origin: CGPoint, speed: CGFloat, completion: @escaping @MainActor () -> Void) {
        let start = drawnOrigin
        stop()
        setFrameOrigin(origin)
        let way = CGPoint(x: start.x - origin.x, y: start.y - origin.y)
        guard way != .zero, let layer, !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion else {
            return completion()
        }
        let spring = CASpringAnimation(perceptualDuration: JournalPagerView.duration, bounce: 0)
        spring.keyPath = "position"
        spring.isAdditive = true
        spring.fromValue = NSValue(point: way)
        spring.toValue = NSValue(point: .zero)
        // The speed as shares of the way left a second.
        spring.initialVelocity = way.x == 0 ? 0 : -speed / way.x
        spring.duration = spring.settlingDuration
        CATransaction.begin()
        CATransaction.setCompletionBlock { MainActor.assumeIsolated(completion) }
        layer.add(spring, forKey: Self.move)
        CATransaction.commit()
    }

    /// Leaves the strip on the end of the move under way.
    func stop() { layer?.removeAnimation(forKey: Self.move) }

    private static let move = "journalTurn"
}
