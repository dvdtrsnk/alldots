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
///
/// While the pages move, only their layers do: AppKit draws no text of a view whose frame is out of sight, so the
/// frames of all pages stay in view until the pages rest.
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
    private let sheets = (0..<3).map { _ in JournalPagerSheet() }
    /// Whether the layers of the pages are where the pages move, and not their frames.
    private var isMoving = false
    var slots = JournalPagerSlots()
    var swipe: Swipe?
    private var state: JournalState?
    private var shown: [JournalSelection?] = [nil, nil, nil]
    private var turns = 0
    /// A swipe turned the page before the diary followed, whose next selection is that turn's. The pages may come to
    /// rest before it arrives, at once with Reduce Motion.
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
        for (host, sheet) in zip(hosts, sheets) {
            host.sizingOptions = []
            host.safeAreaRegions = []
            sheet.addSubview(host)
            strip.addSubview(sheet)
        }
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { nil }

    // MARK: - NSView
    override var isFlipped: Bool { true }

    override func layout() {
        super.layout()
        guard strip.frame.size != bounds.size else { return }
        turns += 1
        strip.move(to: .zero)
        slots.settle()
        isMoving = false
        strip.frame = bounds
        placeSlots()
    }

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        monitor.watch(window) { [weak self] event in self?.takes(event) ?? false }
    }

    /// While the pages move their frames lie over one another; the page in view takes the clicks.
    override func hitTest(_ point: NSPoint) -> NSView? {
        guard isMoving else { return super.hitTest(point) }
        return frame.contains(point) ? sheets[slots.live].hitTest(strip.convert(point, from: superview)) : nil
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
    func refresh() {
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
        // Fingers still down belong to the page that leaves.
        swipe?.isOver = true
        startMoving()
        endEditing()
        slots.begin(way, from: old, to: target)
        paper?.turn(to: slots.live, animated: !strip.reducesMotion)
        if !way.isSideways { strip.move(to: .zero) }
        placeSlots()
        let start = way.start(in: bounds.size)
        play(to: CGPoint(x: -start.x, y: -start.y), speed: speed)
    }

    /// Lets the pages rest where they belong.
    func springBack(speed: CGFloat) { play(to: .zero, speed: speed) }

    private func play(to offset: CGPoint, speed: CGFloat) {
        turns += 1
        let id = turns
        strip.play(to: offset, speed: speed) { [weak self] in
            guard let self, turns == id else { return }
            strip.move(to: .zero)
            slots.settle()
            isMoving = false
            placeSlots()
            refresh()
        }
    }

    /// Readies the pages to be moved, from where they are drawn: the slots of a turn under way take their new places
    /// and the next move goes on from there. A turn up or down is simply done.
    func startMoving() {
        turns += 1
        let drawn = strip.drawnOffset
        let way = slots.turning
        slots.settle()
        isMoving = true
        placeSlots()
        if way?.isSideways == false {
            strip.move(to: .zero)
        } else {
            strip.move(to: CGPoint(x: drawn.x + CGFloat(way?.side ?? 0) * bounds.width, y: 0))
        }
    }

    private func placeSlots() {
        let way = slots.turning
        for (slot, sheet) in sheets.enumerated() {
            var origin = CGPoint(x: CGFloat(slots.places[slot]) * bounds.width, y: 0)
            var isHidden = false
            if let way, !way.isSideways {
                if slot == slots.live {
                    origin = way.start(in: bounds.size)
                } else {
                    isHidden = slots.places[slot] != 0
                }
            }
            sheet.isHidden = isHidden
            sheet.frame = CGRect(origin: isMoving ? .zero : origin, size: bounds.size)
            sheet.shift = isMoving ? origin : .zero
            hosts[slot].frame = sheet.bounds
        }
    }

    /// A note edited on the page that leaves is no longer the one typed into.
    private func endEditing() {
        guard let focused = window?.firstResponder as? NSView, focused.isDescendant(of: strip) else { return }
        window?.makeFirstResponder(nil)
    }

    // MARK: - Constants
    static let duration: Double = 0.35
    static let animation = Animation.interpolatingSpring(duration: duration, bounce: 0)
}

/// The place of one slot on the strip.
@MainActor
class JournalPagerSheet: NSView {

    // MARK: - NSView
    override var isFlipped: Bool { true }

    override init(frame: NSRect) {
        super.init(frame: frame)
        wantsLayer = true
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { nil }

    // MARK: - Shift
    /// How far what lies on this view is drawn from where its frame is.
    var shift: CGPoint {
        get {
            let transform = layer?.sublayerTransform ?? CATransform3DIdentity
            return CGPoint(x: transform.m41, y: transform.m42)
        }
        set {
            CATransaction.begin()
            CATransaction.setDisableActions(true)
            layer?.sublayerTransform = CATransform3DMakeTranslation(newValue.x, newValue.y, 0)
            CATransaction.commit()
        }
    }
}

/// What the slots of the pager lie on, moved as one.
@MainActor
final class JournalPagerStrip: JournalPagerSheet {

    /// Moves at once, without the spring.
    var reducesMotion = false

    /// Where the strip is drawn now, a move under way included.
    var drawnOffset: CGPoint {
        guard let layer, layer.animation(forKey: Self.move) != nil, let drawn = layer.presentation() else {
            return shift
        }
        return CGPoint(x: drawn.sublayerTransform.m41, y: drawn.sublayerTransform.m42)
    }

    /// Puts the strip on `offset` at once.
    func move(to offset: CGPoint) {
        layer?.removeAnimation(forKey: Self.move)
        shift = offset
    }

    /// Moves the strip to `offset` with a spring that does not bounce, starting at `speed` points a second sideways.
    func play(to offset: CGPoint, speed: CGFloat, completion: @escaping @MainActor () -> Void) {
        let start = drawnOffset
        move(to: offset)
        guard start != offset, let layer, !reducesMotion else {
            return completion()
        }
        let spring = CASpringAnimation(perceptualDuration: JournalPagerView.duration, bounce: 0)
        spring.keyPath = "sublayerTransform"
        spring.fromValue = NSValue(caTransform3D: CATransform3DMakeTranslation(start.x, start.y, 0))
        spring.toValue = NSValue(caTransform3D: CATransform3DMakeTranslation(offset.x, offset.y, 0))
        // The speed as shares of the way left a second.
        spring.initialVelocity = offset.x == start.x ? 0 : speed / (offset.x - start.x)
        spring.duration = spring.settlingDuration
        CATransaction.begin()
        CATransaction.setCompletionBlock { MainActor.assumeIsolated(completion) }
        layer.add(spring, forKey: Self.move)
        CATransaction.commit()
    }

    private static let move = "journalTurn"
}
