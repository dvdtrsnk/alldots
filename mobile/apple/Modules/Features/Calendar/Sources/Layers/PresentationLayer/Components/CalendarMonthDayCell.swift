#if os(iOS)
import CoreKit
import DesignSystem
import SwiftUI

/// One day of the iOS month grid, drawn as `CalendarMonthCell` draws it in SwiftUI: the day's number with a line above
/// it, and below what is on the day, laid out by `CalendarDayLayout` at the height of its week. Its views are plain
/// layers, so the month's zoom moves and resizes them with Core Animation rather than laying the day out again in
/// every frame.
@MainActor
final class CalendarMonthDayCell: UIView {

    // MARK: - Properties
    private(set) var date: String?
    private let number = UILabel()
    private let line = UIView()
    private var shapes: [Shape] = []
    private let more = UILabel()
    private var items: [CalendarItem] = []
    private var arrangement: CalendarDayLayout.Arrangement?
    var onOpen: (() -> Void)?

    // MARK: - Init
    override init(frame: CGRect) {
        super.init(frame: frame)
        number.font = .systemFont(ofSize: CalendarMonthCell.digitFontSize, weight: .semibold)
        number.textAlignment = .center
        line.backgroundColor = Self.lineColor
        more.font = .systemFont(ofSize: 10, weight: .medium)
        more.textColor = .secondaryLabel
        more.textAlignment = .center
        [line, number, more].forEach(addSubview)
        isAccessibilityElement = true
        accessibilityTraits = .button
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { nil }

    // MARK: - Methods
    /// Shows `date` with its items, or nothing for a place of the week outside the month.
    func show(_ date: String?, items: [CalendarItem], today: String) {
        isHidden = date == nil
        let items = items.filter { $0.kind != .trace && $0.kind != .sleep }
        let isSame = date == self.date && items == self.items
        self.date = date
        guard let date else { return }
        let isWeekday = CalendarDates.isoWeekday(date) < 6
        number.text = "\(CalendarDates.dayNumber(date))"
        number.textColor = date == today ? UIColor(Theme.Colors.today) : isWeekday ? .label : .secondaryLabel
        accessibilityLabel = CalendarDates.dayTitle(date)
        accessibilityIdentifier = CalendarIdentifiers.day(date)
        guard !isSame else { return }
        self.items = items
        arrangement = nil
        while shapes.count < items.count {
            let shape = Shape()
            insertSubview(shape, belowSubview: more)
            shapes.append(shape)
        }
        for (index, shape) in shapes.enumerated() {
            shape.isHidden = index >= items.count
            if index < items.count { shape.show(items[index]) }
        }
    }

    /// Lays the day out for a week `rowHeight` tall and columns `width` wide and tells whether what the day shows
    /// changed its arrangement; `willChange` is handed the day's layer before such a change, to note where it was.
    @discardableResult
    func layOut(rowHeight: CGFloat, width: CGFloat, willChange: (CALayer) -> Void) -> Bool {
        guard date != nil else { return false }
        let density = CalendarMonthZoom.density(rowHeight)
        let room = CalendarMonthCell.room(rowHeight: rowHeight)
        let layout = CalendarDayLayout(items: items, density: density, room: room, rowHeight: rowHeight, width: width)
        let isChanged = arrangement != nil && arrangement != layout.arrangement
        if isChanged { willChange(layer) }
        arrangement = layout.arrangement
        line.frame = CGRect(x: 0, y: 0, width: width, height: 0.5)
        number.frame = CGRect(
            x: (width - CalendarMonthCell.digitSize) / 2,
            y: CalendarMonthCell.digitTop,
            width: CalendarMonthCell.digitSize,
            height: CalendarMonthCell.digitSize
        )
        let top = CalendarMonthCell.digitTop + CalendarMonthCell.digitSize + CalendarMonthCell.lineGap
        for index in items.indices {
            shapes[index].place(layout.places[index], top: top, density: density)
        }
        more.text = layout.hidden >= 1
            ? String(format: String(localized: "calendar.month.more", bundle: .module), locale: .current, layout.hidden)
            : nil
        more.frame = CGRect(x: 0, y: top + layout.moreY, width: width, height: CalendarDayMore.height)
        more.alpha = density == .compact ? 0 : 1
        return isChanged
    }

    override func accessibilityActivate() -> Bool {
        onOpen?()
        return true
    }
}

// MARK: - Private
private extension CalendarMonthDayCell {

    static let lineColor = UIColor { UIColor.secondaryLabel.resolvedColor(with: $0).withAlphaComponent(0.25) }

    /// One item: a shape in its calendar's colour and, in a detailed week, its title and time.
    final class Shape: UIView {

        private let title = UILabel()
        private let time = UILabel()
        private var tint = UIColor.clear
        private var strength: Double = 0

        override init(frame: CGRect) {
            super.init(frame: frame)
            clipsToBounds = true
            layer.cornerCurve = .continuous
            title.numberOfLines = 2
            title.lineBreakMode = .byTruncatingTail
            title.layer.contentsGravity = .topLeft
            time.layer.contentsGravity = .topLeft
            addSubview(title)
            addSubview(time)
        }

        @available(*, unavailable)
        required init?(coder: NSCoder) { nil }

        func show(_ item: CalendarItem) {
            tint = UIColor(item.tint)
            let font = UIFont.systemFont(ofSize: CalendarDayLayout.fontSize, weight: .semibold)
            title.font = font
            title.textColor = tint
            title.text = item.displayTitle
            time.font = font
            time.textColor = tint.withAlphaComponent(0.7)
            time.text = item.timeText
            strength = -1
        }

        func place(_ place: CalendarDayLayout.Place, top: CGFloat, density: CalendarMonthZoom.Density) {
            frame = place.frame.offsetBy(dx: 0, dy: top)
            if strength != place.strength {
                strength = place.strength
                let base = tint
                let strength = place.strength
                backgroundColor = UIColor { base.resolvedColor(with: $0).withAlphaComponent(strength) }
            }
            let radius = max(place.corners.topLeading, place.corners.topTrailing)
            layer.cornerRadius = radius
            var corners: CACornerMask = []
            if place.corners.topLeading > 0 { corners.insert([.layerMinXMinYCorner, .layerMinXMaxYCorner]) }
            if place.corners.topTrailing > 0 { corners.insert([.layerMaxXMinYCorner, .layerMaxXMaxYCorner]) }
            layer.maskedCorners = corners
            alpha = place.isShown ? 1 : 0
            // The title on one line, or on up to two with the time below it, from the top left of the shape.
            title.numberOfLines = place.isWhole ? 2 : 1
            let isDetailed = density == .details
            title.alpha = isDetailed ? 1 : 0
            let showsTime = isDetailed && place.isWhole
            time.alpha = showsTime ? 1 : 0
            let width = max(place.frame.width - 6, 0)
            let fitted = title.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude))
            title.frame = CGRect(x: 3, y: 1, width: width, height: fitted.height)
            time.frame = CGRect(x: 3, y: title.frame.maxY, width: width, height: time.font.lineHeight)
        }
    }
}
#endif
