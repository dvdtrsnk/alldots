#if os(iOS)
import SwiftUI

/// Moves the calendar from one zoom to another with Core Animation, as `CalendarZoomTransition` describes the change,
/// so the motion runs in the render server, at the display's rate, whatever the main thread is doing.
///
/// The view that goes out is pictured as it is, and the picture moves; its own view is hidden at once. The view that
/// comes in moves itself when it moves as a whole (a month or a year scaling); when parts of it move apart (a month's
/// rows, a day's header) it is pictured in those parts, which move instead, and shown again once they come to rest.
/// The views themselves stay laid out as they rest throughout, so what they measure is where they rest.
@MainActor
final class CalendarZoomAnimator {

    // MARK: - Properties
    let views = CalendarLayerViews()

    // MARK: - State
    /// The pictures of the change under way, and the views it hid.
    private var pictures: [UIView] = []
    private var hidden: [UIView] = []
    private var moved: [UIView] = []
    private var generation = 0

    // MARK: - Methods
    /// Changes from `source` to `change.target`: pictures the views, lets `commit` make the change in SwiftUI
    /// without an animation, and moves the pictures and views as the change describes; `completion` runs once they
    /// are at rest, unless another change began meanwhile.
    func animate(
        _ change: CalendarZoomTransition,
        geometry: CalendarZoomGeometry,
        commit: () -> Void,
        completion: @escaping () -> Void
    ) {
        finish()
        generation += 1
        let current = generation
        guard let canvas = views.canvas else {
            commit()
            completion()
            return
        }
        let motion: [Motion]
        if let shift = change.weekShift {
            motion = monthAndDay(change, shift: shift, geometry: geometry, canvas: canvas)
        } else if change.isBetweenYearAndMonth {
            motion = yearAndMonth(change, canvas: canvas)
        } else {
            motion = crossFade(change, canvas: canvas)
        }
        commit()
        CATransaction.begin()
        CATransaction.setCompletionBlock { [weak self] in
            guard let self, current == generation else { return }
            finish()
            completion()
        }
        for step in motion { step.run() }
        CATransaction.commit()
    }

    /// Ends the change under way at once: its pictures go and the views it hid or moved show as they rest.
    func finish() {
        pictures.forEach { $0.removeFromSuperview() }
        pictures = []
        for view in hidden {
            view.layer.removeAllAnimations()
            view.layer.opacity = 1
        }
        hidden = []
        for view in moved {
            view.layer.removeAllAnimations()
            view.layer.transform = CATransform3DIdentity
            view.layer.opacity = 1
        }
        moved = []
    }
}

// MARK: - Changes
private extension CalendarZoomAnimator {

    /// A month and a day, as the system Calendar moves them, each part on its own course
    /// (`CalendarNativeChoreography`).
    /// The month's selected row is the day's week strip: it moves up, whole, and hands over to the strip's picture at
    /// one frame. The rows above it and the month's name fade, the rows below slide down off the screen as they fade,
    /// the weekday initials jump at once, and the day's timeline comes up from below, the date and the all-day row
    /// after it. Going back, the same parts go the other way, but not as a mirror.
    func monthAndDay(
        _ change: CalendarZoomTransition,
        shift: CGFloat,
        geometry: CalendarZoomGeometry,
        canvas: UIView
    ) -> [Motion] {
        guard let month = views.hosts[.month], let day = views.hosts[.day], let row = geometry.monthRow,
              let header = geometry.dayHeader, let strip = geometry.dayStrip, let digits = geometry.dayDigits,
              let title = geometry.monthTitle, let letters = geometry.monthLetters
        else { return crossFade(change, canvas: canvas) }
        let toDay = change.target == .day
        let origin = canvas.convert(CGPoint.zero, to: month)
        let width = month.bounds.width
        func band(_ top: CGFloat, _ bottom: CGFloat) -> CGRect {
            CGRect(x: 0, y: top, width: width, height: max(bottom - top, 0))
        }
        // Picturing the day in parts renders it in between; what the screen showed stays over it meanwhile.
        let cover = cover(toDay ? month : day, in: canvas)
        let dayPictures = dayPictures(
            day,
            cut: DayCut(header: header, strip: strip, digits: digits, origin: origin, band: band)
        )

        let rowTop = origin.y + row.minY
        let rowBottom = origin.y + row.maxY
        let lettersBottom = origin.y + letters.maxY + 1
        let monthPictures = MonthPictures(
            title: slice(month, band(origin.y + title.minY, origin.y + title.maxY)),
            letters: slice(month, band(origin.y + letters.minY, lettersBottom)),
            above: slice(month, band(lettersBottom, rowTop)),
            kept: slice(month, band(rowTop, rowBottom)),
            below: slice(month, band(rowBottom, month.bounds.height))
        )

        cover?.removeFromSuperview()
        let dayBox = box(over: day, in: canvas)
        [dayPictures.body, dayPictures.backdrop, dayPictures.letters, dayPictures.digits, dayPictures.divider,
         dayPictures.lower].compactMap { $0 }.forEach(dayBox.addSubview)
        let monthBox = box(over: month, in: canvas)
        [monthPictures.title, monthPictures.letters, monthPictures.above, monthPictures.kept, monthPictures.below]
            .compactMap { $0 }.forEach(monthBox.addSubview)
        hide(month)
        hide(day)

        let space = geometry.space.height
        let off = max(space - row.maxY, 0) + 24
        return [Motion(script: {
            if toDay {
                Self.playToDay(month: monthPictures, day: dayPictures, shift: shift, off: off)
            } else {
                Self.playToMonth(month: monthPictures, day: dayPictures, shift: shift, off: off)
            }
        })]
    }

    /// A year and a month: the view zooms on the month's place in the year, the month growing out of its small month
    /// as the year grows past it, or the other way round, each fading as it goes.
    func yearAndMonth(_ change: CalendarZoomTransition, canvas: UIView) -> [Motion] {
        let scale = change.monthScale
        let outgoing = views.hosts[change.source].flatMap { leaving($0, in: canvas) }
        let incoming = views.hosts[change.target]
        let anchor = change.anchor(scale: scale)
        func look(_ view: UIView, scale: CGFloat, shown: Bool) {
            let point = CGPoint(
                x: anchor.x * change.space.width,
                y: anchor.y * change.space.height
            )
            let center = canvas.convert(CGPoint(x: view.bounds.midX, y: view.bounds.midY), from: view)
            let move = CGPoint(x: (point.x - center.x) * (1 - scale), y: (point.y - center.y) * (1 - scale))
            let away = CATransform3DScale(CATransform3DMakeTranslation(move.x, move.y, 0), scale, scale, 1)
            view.layer.transform = shown ? CATransform3DIdentity : away
            view.layer.opacity = shown ? 1 : 0
        }
        let comingScale = change.target == .year ? 1 / scale : scale
        let goingScale = change.source == .year ? 1 / scale : scale
        if let incoming {
            moved.append(incoming)
            look(incoming, scale: comingScale, shown: false)
        }
        if let outgoing { look(outgoing, scale: goingScale, shown: true) }
        let layers = [incoming, outgoing].compactMap { $0?.layer }
        return [Motion(layers: layers) {
            if let incoming { look(incoming, scale: comingScale, shown: true) }
            if let outgoing { look(outgoing, scale: goingScale, shown: false) }
        }]
    }

    /// Any other change: the view that goes out fades, and the one that comes in fades in over it.
    func crossFade(_ change: CalendarZoomTransition, canvas: UIView) -> [Motion] {
        let outgoing = views.hosts[change.source].flatMap { leaving($0, in: canvas) }
        let incoming = views.hosts[change.target]
        if let incoming {
            moved.append(incoming)
            incoming.layer.opacity = 0
        }
        let layers = [incoming, outgoing].compactMap { $0?.layer }
        return [Motion(layers: layers) {
            incoming?.layer.opacity = 1
            outgoing?.layer.opacity = 0
        }]
    }
}

// MARK: - Parts
private extension CalendarZoomAnimator {

    /// The day, in parts: its timeline and glass without the header, and the header cut into the haze above its week
    /// strip, the weekday initials, the numbers, the line under them, and the date with the all-day row.
    func dayPictures(_ day: UIView, cut: DayCut) -> DayPictures {
        let (header, strip, digits, origin, band) = (cut.header, cut.strip, cut.digits, cut.origin, cut.band)
        let parts = views.dayParts
        parts.hidesHeader = true
        parts.hidesBackdrop = true
        refresh(day)
        // Under the header only: the timeline's own top edge, behind the header, is a haze that must not show.
        let body = slice(day, band(origin.y + header.maxY, day.bounds.height), afterUpdate: true)
        parts.hidesHeader = false
        parts.hidesBackdrop = false
        parts.showsOnlyBackdrop = true
        refresh(day)
        let backdrop = slice(day, band(0, origin.y + header.maxY), afterUpdate: true)
        parts.showsOnlyBackdrop = false
        parts.showsOnlyHeader = true
        refresh(day)
        let stripTop = origin.y + strip.minY
        let digitsTop = origin.y + digits.minY
        let dividerTop = origin.y + strip.maxY + 6
        let lowerTop = dividerTop + 1
        // The first picture draws the header on its own; the others are cut from what it drew.
        let pictures = DayPictures(
            body: body,
            backdrop: backdrop,
            letters: slice(day, band(stripTop, digitsTop), afterUpdate: true),
            digits: slice(day, band(digitsTop, dividerTop)),
            divider: slice(day, band(dividerTop, lowerTop)),
            lower: slice(day, band(lowerTop, origin.y + header.maxY))
        )
        parts.showsOnlyHeader = false
        refresh(day)
        return pictures
    }
}

// MARK: - Pictures
private extension CalendarZoomAnimator {

    /// A view of the canvas as large as `host`, lying where it lies, that the pictures of its parts go in.
    func box(over host: UIView, in canvas: UIView) -> UIView {
        let box = UIView(frame: canvas.convert(host.bounds, from: host))
        box.isUserInteractionEnabled = false
        canvas.addSubview(box)
        pictures.append(box)
        return box
    }

    /// A picture of the whole of `host` as it shows now, lying where it lies.
    func picture(_ host: UIView, afterUpdate: Bool) -> UIView? {
        slice(host, host.bounds, afterUpdate: afterUpdate)
    }

    /// A picture of `rect` of `host`, lying where that part lies in the box over `host`.
    func slice(_ host: UIView, _ rect: CGRect, afterUpdate: Bool = false) -> UIView? {
        guard rect.width > 0, rect.height > 0,
              let picture = host.resizableSnapshotView(
                  from: rect,
                  afterScreenUpdates: afterUpdate,
                  withCapInsets: .zero
              )
        else { return nil }
        picture.frame = rect
        return picture
    }

    /// The view that goes out pictured whole, in the canvas, its own view hidden.
    /// A picture of `host` laid over it for a moment, while the host is drawn differently to be pictured in parts.
    func cover(_ host: UIView, in canvas: UIView) -> UIView? {
        guard let picture = picture(host, afterUpdate: false) else { return nil }
        picture.frame = canvas.convert(host.bounds, from: host)
        canvas.addSubview(picture)
        return picture
    }

    func leaving(_ host: UIView, in canvas: UIView) -> UIView? {
        let box = box(over: host, in: canvas)
        guard let picture = picture(host, afterUpdate: false) else { return nil }
        box.addSubview(picture)
        hide(host)
        return box
    }

    /// Lays `host` out and draws it again at once, for a picture of what SwiftUI changed in it a moment ago.
    func refresh(_ host: UIView) {
        // A change of the selected day reaches the strip's capsule in a few passes, each set off by the one before.
        for _ in 0..<4 {
            host.setNeedsLayout()
            host.layoutIfNeeded()
        }
    }

    func hide(_ host: UIView) {
        host.layer.opacity = 0
        hidden.append(host)
    }
}
#endif
