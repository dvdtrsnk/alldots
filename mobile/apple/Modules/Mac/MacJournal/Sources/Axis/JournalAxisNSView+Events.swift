import AppKit
import CoreKit

// MARK: - Scrolling
extension JournalAxisNSView {

    /// Takes every scroll that begins over the axis, to its end.
    func takes(_ event: NSEvent) -> Bool {
        let begins = event.phase.contains(.mayBegin) || event.phase.contains(.began)
        let isWheel = event.phase.isEmpty && event.momentumPhase.isEmpty
        if begins || isWheel {
            let point = convert(event.locationInWindow, from: nil)
            guard bounds.contains(point), !isHiddenOrHasHiddenAncestor else {
                if begins { gesture = nil }
                return false
            }
        } else if gesture == nil {
            return false
        }
        scroll(with: event)
        return true
    }

    private func scroll(with event: NSEvent) {
        if event.phase.isEmpty, event.momentumPhase.isEmpty { return turnWheel(event) }
        if event.phase.contains(.mayBegin) || event.phase.contains(.began) {
            restTimer?.invalidate()
            catchMotion()
            gesture = ScrollGesture(row: row(at: convert(event.locationInWindow, from: nil)))
        }
        follow(event)
        // The fingers are up: the system goes on with the scroll's momentum at once, or not at all.
        if event.phase.contains(.ended) { restSoon() }
        if event.phase.contains(.cancelled) || event.momentumPhase.contains(.ended) {
            gesture = nil
            rest()
        } else if event.momentumPhase.contains(.began) {
            restTimer?.invalidate()
        }
    }

    /// Moves the row the scroll began on, or hands a scroll along the page to the page.
    private func follow(_ event: NSEvent) {
        guard var current = gesture else { return }
        let wasUndecided = current.direction.verdict == .undecided
        let delta = CGSize(width: event.scrollingDeltaX, height: event.scrollingDeltaY)
        let verdict = current.direction.add(delta)
        switch verdict {
        case .undecided:
            current.held.append(event)
            gesture = current
        case .sideways:
            gesture = current
            guard let row = current.row else { return }
            drag(row, by: wasUndecided ? current.direction.travel.width : delta.width)
        case .vertical:
            let held = current.held
            current.held = []
            gesture = current
            (held + [event]).forEach(onPageScroll)
        }
    }

    private func drag(_ row: JournalAxisRowView, by distance: CGFloat) {
        move(row, to: row.offset - distance)
    }

    /// Puts `row` on `offset`, as far as every row has periods, and the other rows under the same moment.
    private func move(_ row: JournalAxisRowView, to offset: CGFloat) {
        let moment = clamped(row.track.moment(at: offset / row.kind.cellWidth))
        place(at: moment)
        askForWindow(around: moment)
        hoverUnderPointer()
    }

    /// The wheel of a mouse, which has no fingers to follow: a notch moves the row under the pointer by one period,
    /// faster turning by more.
    private func turnWheel(_ event: NSEvent) {
        let isSideways = abs(event.scrollingDeltaX) > abs(event.scrollingDeltaY)
        let delta = isSideways ? event.scrollingDeltaX : event.scrollingDeltaY
        guard delta != 0, let row = row(at: convert(event.locationInWindow, from: nil)) else { return }
        if event.hasPreciseScrollingDeltas {
            catchMotion()
            drag(row, by: delta)
            return restSoon()
        }
        let count = min(max(Int((abs(delta) / 2).rounded()), 1), 6)
        step(row, by: delta > 0 ? -count : count)
    }

    /// Moves the axis by `steps` periods of `row`, on from where it is going.
    private func step(_ row: JournalAxisRowView, by steps: Int) {
        guard !row.cells.isEmpty else { return }
        let index = row.track.index(at: motion?.target ?? cursor ?? anchor) + steps
        animate(to: clamped(row.track.middle(of: min(max(index, 0), row.cells.count - 1))))
    }

    private func restSoon() {
        restTimer?.invalidate()
        restTimer = Timer.scheduledTimer(withTimeInterval: 0.1, repeats: false) { [weak self] _ in
            MainActor.assumeIsolated {
                self?.gesture = nil
                self?.rest()
            }
        }
    }

    private func row(at point: NSPoint) -> JournalAxisRowView? {
        rowViews.first { point.y < $0.frame.maxY + JournalAxisLayout.rowSpacing / 2 } ?? rowViews.last
    }
}

// MARK: - Mouse
extension JournalAxisNSView {

    override func mouseDown(with event: NSEvent) {
        let point = convert(event.locationInWindow, from: nil)
        window?.makeFirstResponder(self)
        // The second click of a double click means the period the first one picked, which is on its way to the middle.
        guard event.clickCount < 2, let row = row(at: point) else { return }
        catchMotion()
        press = Press(row: row, start: point, last: point.x)
    }

    override func mouseDragged(with event: NSEvent) {
        guard var press else { return }
        let point = convert(event.locationInWindow, from: nil)
        if !press.isDragging, abs(point.x - press.start.x) > Self.dragThreshold {
            press.isDragging = true
            NSCursor.closedHand.push()
        }
        press.samples.add(point.x, at: event.timestamp)
        // Step by step, because the window of the row may move under the pointer.
        if press.isDragging {
            drag(press.row, by: point.x - press.last)
            press.last = point.x
        }
        self.press = press
    }

    override func mouseUp(with event: NSEvent) {
        guard let press else { return }
        self.press = nil
        if press.isDragging {
            NSCursor.pop()
            // The row runs on a little at the speed it was let go at.
            let run = press.samples.speed(at: event.timestamp) * Self.projection
            let moment = press.row.track.moment(at: (press.row.offset - run) / press.row.kind.cellWidth)
            animate(to: clamped(moment))
        } else if let cell = cell(at: press.start) {
            onSelect(cell, event.modifierFlags)
        } else {
            rest()
        }
    }

    override func menu(for event: NSEvent) -> NSMenu? {
        cell(at: convert(event.locationInWindow, from: nil)).flatMap(menuForCell)
    }

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        trackingAreas.forEach(removeTrackingArea)
        addTrackingArea(NSTrackingArea(
            rect: .zero,
            options: [.mouseMoved, .mouseEnteredAndExited, .activeInKeyWindow, .inVisibleRect],
            owner: self
        ))
    }

    override func mouseMoved(with event: NSEvent) {
        hover(at: convert(event.locationInWindow, from: nil))
    }

    override func mouseExited(with event: NSEvent) { hover(at: nil) }

    // MARK: - Private
    private func cell(at point: NSPoint) -> JournalAxisCell? {
        guard bounds.contains(point), let row = row(at: point) else { return nil }
        return row.cell(at: row.index(at: point.x))
    }

    func hover(at point: NSPoint?) {
        let hovered = point.flatMap(row(at:))
        for row in rowViews { row.hover(at: row === hovered ? point?.x : nil) }
    }

    /// The rows moved under a pointer that stands still.
    func hoverUnderPointer() {
        guard let window, press == nil else { return }
        let point = convert(window.mouseLocationOutsideOfEventStream, from: nil)
        hover(at: bounds.contains(point) ? point : nil)
    }

    // MARK: - Constants
    private static let dragThreshold: CGFloat = 4
    /// How far on, in seconds of its speed, a dragged row runs.
    private static let projection: CGFloat = 0.25
}
