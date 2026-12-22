import AppKit
import CoreKit

// MARK: - Moving to a moment
extension JournalAxisNSView {

    /// Moves every row, played by Core Animation, until `target` is in its middle.
    func animate(to target: Double) {
        guard bounds.width > 0, !rowViews.isEmpty else {
            cursor = target
            return
        }
        if let motion, abs(motion.target - target) < Self.sameMoment { return }
        catchMotion()
        gesture = nil
        restTimer?.invalidate()
        let start = cursor ?? target
        let isThere = rowViews.allSatisfy { row in
            abs(row.offset - row.track.position(of: target) * row.kind.cellWidth) < Self.restTolerance
        }
        guard !isThere, !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion else {
            place(at: target)
            return rest()
        }
        motions += 1
        let id = motions
        motion = Motion(id: id, target: target)
        cursor = target
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        CATransaction.setCompletionBlock { [weak self] in
            MainActor.assumeIsolated { self?.finishMotion(id) }
        }
        let duration = Double(Self.curve.count - 1) / Self.samplesPerSecond
        for row in rowViews {
            let offsets = Self.curve.map { progress -> CGFloat in
                row.track.position(of: start + (target - start) * progress) * row.kind.cellWidth
            }
            row.play(offsets, duration: duration)
        }
        CATransaction.commit()
        startLink()
        hover(at: nil)
        askForWindow(around: target)
    }

    private func finishMotion(_ id: Int) {
        guard motion?.id == id else { return }
        stopMotion()
        rowViews.forEach { $0.refreshCells(at: $0.offset) }
        rest()
    }

    /// Ends the move under way with the rows on its target.
    func stopMotion() {
        link?.invalidate()
        link = nil
        motion = nil
        rowViews.forEach { $0.stopPlaying() }
    }

    /// Ends the move under way with the rows where they are drawn.
    func catchMotion() {
        guard motion != nil, let row = rowViews.last else { return }
        let drawn = row.track.moment(at: row.drawnOffset / row.kind.cellWidth)
        stopMotion()
        place(at: drawn)
    }

    // MARK: - Display link
    private func startLink() {
        guard link == nil else { return }
        let link = displayLink(target: self, selector: #selector(tick))
        link.add(to: .main, forMode: .common)
        self.link = link
    }

    /// Gives the rows the periods they come to as the move draws them.
    @objc
    private func tick() {
        rowViews.forEach { $0.refreshCells(at: $0.drawnOffset) }
    }

    // MARK: - Windows
    /// Near the edge of the window (a year of it, so that the periods around the cursor are always there) the axis asks
    /// for one around `moment`.
    func askForWindow(around moment: Double) {
        guard let range = cursorRange else { return }
        guard moment - range.lowerBound < Self.edgeDays || range.upperBound - moment < Self.edgeDays else { return }
        let day = JournalDay.day(at: min(moment, range.upperBound - 1))
        guard askedAround?.prefix(4) != day.prefix(4) else { return }
        askedAround = day
        onMove(day)
    }

    /// The axis came to rest.
    func rest() {
        guard let cursor else { return }
        askForWindow(around: cursor)
        hoverUnderPointer()
        NSAccessibility.post(element: self, notification: .layoutChanged)
    }

    // MARK: - Constants
    /// A move shorter than this, in points, is not animated.
    private static let restTolerance: CGFloat = 0.5
    private static let sameMoment: Double = 0.0001
    private static let edgeDays: Double = 365
    /// How often the curve is sampled: twice the highest rate of a display, so the straight lines between the samples
    /// cannot be told from the curve.
    private static let samplesPerSecond: Double = 240

    /// The progress of a move from 0 to 1 at every sample: a critically damped spring that settles in about half a
    /// second.
    private static let curve: [Double] = {
        let omega = 14.0
        var values: [Double] = []
        var time = 0.0
        repeat {
            values.append(1 - (1 + omega * time) * exp(-omega * time))
            time += 1 / samplesPerSecond
        } while (values.last ?? 1) < 0.9996
        return values + [1]
    }()
}
