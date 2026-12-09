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

    /// A month and a day: the month's parts above the selected day's row and the row fade, the rows below slide down
    /// off the screen, and the whole month moves by `shift` so the row lands on the day's strip; the day's header rides
    /// on the row, its strip as wide, while the day fades as a whole. The month lies above the day.
    func monthAndDay(
        _ change: CalendarZoomTransition,
        shift: CGFloat,
        geometry: CalendarZoomGeometry,
        canvas: UIView
    ) -> [Motion] {
        guard let month = views.hosts[.month], let day = views.hosts[.day], let row = geometry.monthRow,
              let header = geometry.dayHeader, let strip = geometry.dayStrip
        else { return crossFade(change, canvas: canvas) }
        let toDay = change.target == .day
        let origin = canvas.convert(CGPoint.zero, to: month)
        let width = month.bounds.width
        func band(_ top: CGFloat, _ bottom: CGFloat) -> CGRect {
            CGRect(x: 0, y: top, width: width, height: max(bottom - top, 0))
        }
        // Picturing the day in parts renders it in between; what the screen showed stays over it meanwhile.
        let cover = cover(toDay ? month : day, in: canvas)

        let (body, headerBands) = dayPictures(day, header: header, strip: strip, origin: origin, band: band)

        // The month, in the parts that part ways: above the row, the row, below it.
        let rowTop = origin.y + row.minY
        let rowBottom = origin.y + row.maxY
        let above = slice(month, band(0, rowTop))
        let kept = slice(month, band(rowTop, rowBottom))
        let below = slice(month, band(rowBottom, month.bounds.height))

        cover?.removeFromSuperview()
        let dayBox = box(over: day, in: canvas)
        if let body { dayBox.addSubview(body) }
        for (band, _) in headerBands { dayBox.addSubview(band) }
        let monthBox = box(over: month, in: canvas)
        [above, kept, below].compactMap { $0 }.forEach(monthBox.addSubview)
        hide(month)
        hide(day)

        let widening = CalendarWeekStrip.widening(in: day.bounds.width)
        let drop = geometry.space.height + shift
        func dayLook(shown: Bool) {
            dayBox.layer.opacity = shown ? 1 : 0
            for (band, isStrip) in headerBands {
                var transform = CATransform3DMakeTranslation(0, shown ? 0 : shift, 0)
                if isStrip, !shown { transform = CATransform3DScale(transform, widening, 1, 1) }
                band.layer.transform = transform
            }
        }
        func monthLook(shown: Bool) {
            monthBox.layer.transform = CATransform3DMakeTranslation(0, shown ? 0 : -shift, 0)
            above?.layer.opacity = shown ? 1 : 0
            kept?.layer.opacity = shown ? 1 : 0
            below?.layer.transform = CATransform3DMakeTranslation(0, shown ? 0 : drop, 0)
        }
        dayLook(shown: !toDay)
        monthLook(shown: toDay)
        let layers = [dayBox, monthBox, above, kept, below].compactMap { $0 } + headerBands.map(\.0)
        return [Motion(layers: layers.map(\.layer)) {
            dayLook(shown: toDay)
            monthLook(shown: !toDay)
        }]
    }

    /// The day: its timeline and glass, and above them its header in three bands, `true` for the strip in the middle.
    func dayPictures(
        _ day: UIView,
        header: CGRect,
        strip: CGRect,
        origin: CGPoint,
        band: (CGFloat, CGFloat) -> CGRect
    ) -> (body: UIView?, header: [(UIView, Bool)]) {
        let parts = views.dayParts
        parts.hidesHeader = true
        refresh(day)
        let body = picture(day, afterUpdate: true)
        parts.hidesHeader = false
        parts.showsOnlyHeader = true
        refresh(day)
        let stripTop = origin.y + strip.minY
        let stripBottom = origin.y + strip.maxY
        // The first picture draws the header on its own; the others are cut from what it drew.
        let bands = [
            slice(day, band(0, stripTop), afterUpdate: true).map { ($0, false) },
            slice(day, band(stripTop, stripBottom)).map { ($0, true) },
            slice(day, band(stripBottom, origin.y + header.maxY)).map { ($0, false) }
        ].compactMap { $0 }
        parts.showsOnlyHeader = false
        refresh(day)
        return (body, bands)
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
        host.setNeedsLayout()
        host.layoutIfNeeded()
    }

    func hide(_ host: UIView) {
        host.layer.opacity = 0
        hidden.append(host)
    }
}

// MARK: - Motion
/// A move of some layers to new values, made in a spring without a bounce as long as the change's SwiftUI animation,
/// at up to the display's highest rate.
@MainActor
private struct Motion {

    let layers: [CALayer]
    let change: () -> Void

    func run() {
        let before = layers.map { (opacity: $0.opacity, transform: $0.transform) }
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        change()
        CATransaction.commit()
        for (layer, old) in zip(layers, before) {
            if layer.opacity != old.opacity {
                layer.add(Self.spring("opacity", from: old.opacity), forKey: "calendar.zoom.opacity")
            }
            if !CATransform3DEqualToTransform(layer.transform, old.transform) {
                layer.add(Self.spring("transform", from: old.transform), forKey: "calendar.zoom.transform")
            }
        }
    }

    static func spring(_ keyPath: String, from value: Any) -> CASpringAnimation {
        let animation = CASpringAnimation(perceptualDuration: CalendarZoomTransition.duration, bounce: 0)
        animation.keyPath = keyPath
        animation.fromValue = value
        animation.duration = animation.settlingDuration
        animation.preferredFrameRateRange = CAFrameRateRange(minimum: 80, maximum: 120, preferred: 120)
        return animation
    }
}

/// Where the parts a change between a month and a day moves apart lie in the zoom space, and how large that is.
struct CalendarZoomGeometry {

    var monthRow: CGRect?
    var dayHeader: CGRect?
    var dayStrip: CGRect?
    var space: CGSize
}
#endif
