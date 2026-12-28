#if os(iOS)
import CoreKit
import SwiftUI

// MARK: - Moving to a period
extension JournalAxisUIView {

    /// Scrolls every row, animated by Core Animation, until `target` is in its middle.
    func animate(to target: Double) {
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

    func finishMotion(_ id: Int) {
        guard let motion, motion.id == id else { return }
        stopMotion()
        scrolls.forEach { $0.refreshCells() }
        rest()
    }

    /// Ends the move under way, leaving the rows where they are drawn.
    func stopMotion() {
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
    func catchMotion() {
        guard motion != nil else { return }
        stopMotion()
        cursor = drawnCursor() ?? cursor
        isCaught = true
        scrolls.forEach { $0.refreshCells() }
    }

    /// Every finger is up: a touch that caught the move, and moved nothing, leaves the rows at rest.
    func liftCatchingTouch() {
        guard isCaught else { return }
        isCaught = false
        if driver == nil, motion == nil { rest() }
    }

    // MARK: - Display link
    func startLink() {
        guard link == nil else { return }
        let link = CADisplayLink(target: Frame(view: self), selector: #selector(Frame.tick(_:)))
        link.preferredFrameRateRange = Self.frameRates
        link.add(to: .main, forMode: .common)
        self.link = link
    }

    /// Gives the rows the periods they come to as the move draws them.
    func tick() {
        for scroll in scrolls {
            let drawn = scroll.layer.presentation()?.bounds.origin.x ?? scroll.contentOffset.x
            scroll.refreshCells(offset: drawn)
        }
    }

    final class Frame: NSObject {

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
    func tapped(_ scroll: JournalAxisRowScroll, at index: Int) {
        guard scroll.cells.indices.contains(index) else { return }
        let cell = scroll.cells[index]
        // The selection changes first, so the page starts to turn as the axis starts to move.
        onSelect(cell)
        animate(to: scroll.track.middle(of: index))
    }

    /// An accessibility scroll of the row of `kind` moves the axis one period of it.
    func step(by steps: Int, in kind: JournalPeriodKind) {
        let current = cursor ?? anchor
        var target = current + Double(steps) * kind.typicalSpan
        if let range = cursorRange { target = min(max(target, range.lowerBound), range.upperBound) }
        animate(to: target)
    }

    // MARK: - Rest
    func setMoving(_ moving: Bool) {
        guard moving != isMoving else { return }
        isMoving = moving
        onMoving(moving)
    }

    /// The axis came to rest: near the edge of the windows, they move around the moment it reached.
    func rest() {
        driver = nil
        setMoving(false)
        guard let cursor, let range = cursorRange else { return }
        let edge = JournalAxisLayout.edgeDays
        if cursor - range.lowerBound < edge || range.upperBound - cursor < edge {
            onMove(JournalAxisTrack.key(cursor))
        }
    }

    // MARK: - Constants
    static let key = "journalAxisMove"
    /// The share of a row's width at each edge where the cells fade out.
    static let fade: CGFloat = 0.14
    /// How often the curve is sampled: twice the display's highest rate, so the samples are joined by straight lines
    /// no frame can tell from the curve.
    static let samplesPerSecond: Double = 240
    static let frameRates = CAFrameRateRange(minimum: 80, maximum: 120, preferred: 120)
    /// A move shorter than this, in points, is not animated; a move to a moment this close to the one under way is
    /// the same move.
    static let restTolerance: CGFloat = 0.5
    static let sameTarget: Double = 0.0001

    /// The progress of a move from 0 to 1 at every sample: a critically damped spring, as the system's smooth scroll
    /// animation, that settles in about half a second.
    static func curve() -> [CGFloat] {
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
#endif
