import AppKit

/// One movement of the fingers over the timeline: which way it goes, decided once by its first points, and where it
/// began.
struct TimelineScrollGesture {

    enum Axis {

        case hours, days, strip
    }

    var axis: Axis?
    /// The events before the axis was known. The scroll view takes a whole movement for itself once it hears of its
    /// beginning, so it hears of it only when the hours are what moves.
    var held: [NSEvent] = []
    var travel = CGSize.zero
    /// The run of days it began on.
    var origin: CalDay?
    /// How fast the days moved lately, in days a second.
    var velocity: CGFloat = 0
    var last: TimeInterval = 0
    /// Where a pinch holds the hours, from the top of the visible part.
    var pinch: CGFloat?
    /// When a notched wheel last turned the days.
    var wheelTurn: TimeInterval = 0
}

// MARK: - Moving the days
extension CalendarTimelineView {

    /// Moves the days so that `day` begins the run in view.
    func go(to day: CalDay, animated: Bool, velocity: CGFloat = 0) {
        motion?.stop()
        motion = nil
        let isFar = abs(CGFloat(day.number) - position) > CGFloat(span) * 3.2
        target = day
        actions?.arrived(at: day)
        guard animated, !isFar, window != nil, !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion else {
            position = CGFloat(day.number)
            refresh()
            tellAnchor()
            return
        }
        fill()
        motion = CalendarMotion(
            in: self, from: position, to: CGFloat(day.number), velocity: velocity
        ) { [weak self] value, isDone in
            guard let self else { return }
            moveDays(to: value)
            if isDone {
                motion = nil
                refresh()
            }
        }
    }

    /// Shows the days from the fraction `value` on, drawing only days that were never shown.
    private func moveDays(to value: CGFloat) {
        let shown = shownDays
        position = value
        if shownDays != shown {
            fill()
            let isTodayShown = shownDays.contains(input.today)
            grid.now = isTodayShown ? input.now : nil
            layOutRow()
        }
        layOutDays()
        tellAnchor()
    }
}

// MARK: - Fingers
extension CalendarTimelineView {

    override func scrollWheel(with event: NSEvent) {
        if event.modifierFlags.contains(.command) {
            let hours = scroll.contentView
            let hold = hours.convert(event.locationInWindow, from: nil).y - hours.bounds.minY
            let step = event.hasPreciseScrollingDeltas ? event.scrollingDeltaY * 0.25 : event.scrollingDeltaY * 4
            setHourHeight(metrics.hourHeight + step, keeping: hold)
            actions?.setHourHeight(metrics.hourHeight)
            return
        }
        guard event.hasPreciseScrollingDeltas, !(event.phase.isEmpty && event.momentumPhase.isEmpty) else {
            wheel(event)
            return
        }
        if event.phase.contains(.mayBegin) || event.phase.contains(.began) {
            gesture = TimelineScrollGesture(origin: target, last: event.timestamp)
        }
        if gesture.axis == nil { gesture.axis = axis(after: event) }
        switch gesture.axis {
        case .days: scrollDays(event)
        case .strip: scrollStrip(by: event.scrollingDeltaY)
        case .hours:
            let held = gesture.held
            gesture.held = []
            (held + [event]).forEach(scroll.scrollWheel)
        case nil: gesture.held.append(event)
        }
    }

    /// A wheel with notches scrolls the hours, and with Shift turns the days one run a notch.
    private func wheel(_ event: NSEvent) {
        if abs(event.scrollingDeltaX) > abs(event.scrollingDeltaY) {
            guard event.timestamp - gesture.wheelTurn > 0.12 else { return }
            gesture.wheelTurn = event.timestamp
            go(to: target + (event.scrollingDeltaX < 0 ? span : -span), animated: true)
        } else if isOverStrip(event), stripContentHeight > stripHeight {
            scrollStrip(by: event.scrollingDeltaY * 8)
        } else {
            scroll.scrollWheel(with: event)
        }
    }

    private func axis(after event: NSEvent) -> TimelineScrollGesture.Axis? {
        gesture.travel.width += event.scrollingDeltaX
        gesture.travel.height += event.scrollingDeltaY
        let (across, along) = (abs(gesture.travel.width), abs(gesture.travel.height))
        guard max(across, along) > 2.5 else { return nil }
        if across > along * 1.15 {
            motion?.stop()
            motion = nil
            return .days
        }
        return isOverStrip(event) && stripContentHeight > stripHeight + 1 ? .strip : .hours
    }

    private func isOverStrip(_ event: NSEvent) -> Bool {
        stripClip.frame.insetBy(dx: -TimelineMetrics.gutter, dy: 0)
            .contains(convert(event.locationInWindow, from: nil))
    }

    func scrollStrip(by delta: CGFloat) {
        let most = max(stripContentHeight - stripHeight, 0)
        let offset = min(max(stripOffset - delta, 0), most)
        guard offset != stripOffset else { return }
        stripOffset = offset
        layOutDays()
        tellAnchor()
    }

    private func scrollDays(_ event: NSEvent) {
        // The days come to rest by their own spring; the system's momentum is not used.
        guard event.momentumPhase.isEmpty else { return }
        if event.phase.contains(.ended) || event.phase.contains(.cancelled) {
            settle()
            return
        }
        let days = -event.scrollingDeltaX / dayWidth
        let elapsed = event.timestamp - gesture.last
        if elapsed > 0 { gesture.velocity = gesture.velocity * 0.4 + days / CGFloat(max(elapsed, 0.004)) * 0.6 }
        gesture.last = event.timestamp
        moveDays(to: position + days)
    }

    /// Brings the days to rest on a run: the one they were thrown at, at least the next one for a flick.
    private func settle() {
        let origin = gesture.origin ?? target
        let run = CGFloat(span)
        let thrown = position + gesture.velocity * 0.18
        var runs = ((thrown - CGFloat(origin.number)) / run).rounded()
        let isFlick = abs(gesture.velocity) > run * 0.35
        let hasTravelled = abs(position - CGFloat(origin.number)) > run * 0.06
        if runs == 0, isFlick, hasTravelled { runs = gesture.velocity > 0 ? 1 : -1 }
        let day = origin + Int(runs) * span
        // The movement keeps its axis: the momentum that follows belongs to the days too and must not stop them.
        go(to: day, animated: true, velocity: min(max(gesture.velocity, -run * 12), run * 12))
    }

    override func magnify(with event: NSEvent) {
        if event.phase.contains(.began) {
            let point = scroll.contentView.convert(event.locationInWindow, from: nil)
            gesture.pinch = point.y - scroll.contentView.bounds.minY
        }
        let hold = gesture.pinch ?? scroll.contentView.bounds.height / 2
        setHourHeight(metrics.hourHeight * (1 + event.magnification), keeping: hold)
        if event.phase.contains(.ended) || event.phase.contains(.cancelled) {
            actions?.setHourHeight(metrics.hourHeight)
            gesture.pinch = nil
        }
    }
}
