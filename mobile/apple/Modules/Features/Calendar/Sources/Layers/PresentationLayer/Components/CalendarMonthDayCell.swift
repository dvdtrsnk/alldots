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
    private var isDetailed = false
    var onOpen: (() -> Void)?

    // MARK: - Init
    override init(frame: CGRect) {
        super.init(frame: frame)
        number.font = .systemFont(ofSize: CalendarMonthCell.digitFontSize, weight: .semibold)
        number.textAlignment = .center
        number.layer.cornerRadius = CalendarMonthCell.digitSize / 2
        number.layer.masksToBounds = true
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
        // Today's number is white on a disc in today's colour, as the day view's week strip shows it.
        let isToday = date == today
        number.backgroundColor = isToday ? UIColor(Theme.Colors.today) : .clear
        number.textColor = isToday ? .white : isWeekday ? .label : .secondaryLabel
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
        isDetailed = density == .details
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

    /// Shows the item with `id` in its full colour, as a tapped item of the day view is shown before it opens, or none.
    func highlight(_ id: String?) {
        for (index, shape) in shapes.enumerated() where index < items.count {
            shape.isHighlighted = items[index].id == id
        }
    }

    /// The item shown at `point` of the cell, when the week is detailed enough to show items one by one.
    func itemID(at point: CGPoint) -> String? {
        guard isDetailed else { return nil }
        for (index, shape) in shapes.enumerated().reversed()
        where index < items.count && !shape.isHidden && shape.alpha > 0.5 && shape.frame.contains(point) {
            return items[index].id
        }
        return nil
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
        var isHighlighted = false {
            didSet { if isHighlighted != oldValue { refreshColors() } }
        }

        override init(frame: CGRect) {
            super.init(frame: frame)
            clipsToBounds = true
            layer.cornerCurve = .continuous
            title.numberOfLines = 2
            title.lineBreakMode = .byTruncatingTail
            title.layer.contentsGravity = .topLeft
            time.layer.contentsGravity = .topLeft
            time.adjustsFontSizeToFitWidth = true
            time.minimumScaleFactor = 0.6
            time.lineBreakMode = .byClipping
            addSubview(title)
            addSubview(time)
        }

        @available(*, unavailable)
        required init?(coder: NSCoder) { nil }

        func show(_ item: CalendarItem) {
            tint = UIColor(item.tint)
            let font = UIFont.systemFont(ofSize: CalendarDayLayout.fontSize, weight: .semibold)
            title.font = font
            title.text = item.displayTitle
            time.font = font
            time.text = item.startText
            isHighlighted = false
            refreshColors()
            strength = -1
        }

        /// Whether `title` at `fontSize` takes no more than three lines and leaves room for the time under it.
        static func fits(title: String, fontSize: CGFloat, width: CGFloat, height: CGFloat, showsTime: Bool) -> Bool {
            let font = UIFont.systemFont(ofSize: fontSize, weight: .semibold)
            let bounds = (title as NSString).boundingRect(
                with: CGSize(width: width, height: .greatestFiniteMagnitude),
                options: [.usesLineFragmentOrigin, .usesFontLeading],
                attributes: [.font: font],
                context: nil
            )
            let lines = (bounds.height / font.lineHeight).rounded()
            let room = height - 2 - (showsTime ? font.lineHeight : 0)
            return lines <= 3 && lines * font.lineHeight <= room
        }

        /// The colours of the shape and its text: the calendar's tint at its strength, or the full tint with white text.
        private func refreshColors() {
            let base = tint
            let fill = isHighlighted ? 1 : max(strength, 0)
            backgroundColor = UIColor { base.resolvedColor(with: $0).withAlphaComponent(fill) }
            title.textColor = isHighlighted ? .white : tint
            time.textColor = isHighlighted ? UIColor.white.withAlphaComponent(0.85) : tint.withAlphaComponent(0.7)
        }

        func place(_ place: CalendarDayLayout.Place, top: CGFloat, density: CalendarMonthZoom.Density) {
            frame = place.frame.offsetBy(dx: 0, dy: top)
            if strength != place.strength {
                strength = place.strength
                refreshColors()
            }
            let radius = max(place.corners.topLeading, place.corners.topTrailing)
            layer.cornerRadius = radius
            var corners: CACornerMask = []
            if place.corners.topLeading > 0 { corners.insert([.layerMinXMinYCorner, .layerMinXMaxYCorner]) }
            if place.corners.topTrailing > 0 { corners.insert([.layerMaxXMinYCorner, .layerMaxXMaxYCorner]) }
            layer.maskedCorners = corners
            alpha = place.isShown ? 1 : 0
            // The title on one line, or on up to two with the time below it, from the top left of the shape.
            title.numberOfLines = place.isWhole ? 3 : 1
            let isDetailed = density == .details
            title.alpha = isDetailed ? 1 : 0
            let showsTime = isDetailed && place.isWhole
            time.alpha = showsTime ? 1 : 0
            let inset = CalendarDayLayout.textInset(for: place)
            let width = max(place.frame.width - inset * 2, 0)
            // A card that is whole shows its title entire: the text is made smaller, down to a limit, until the title
            // on up to three lines and the time fit in the card, which does not grow for it.
            var fontSize = CalendarDayLayout.fontSize
            if place.isWhole {
                let lowest = CalendarDayLayout.smallestFontSize
                while fontSize > lowest, !Self.fits(title: title.text ?? "", fontSize: fontSize, width: width,
                                                    height: place.frame.height, showsTime: time.text != nil) {
                    fontSize -= 0.5
                }
                title.numberOfLines = 3
            }
            title.font = .systemFont(ofSize: fontSize, weight: .semibold)
            time.font = .systemFont(ofSize: fontSize, weight: .semibold)
            let fitted = title.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude))
            title.frame = CGRect(x: inset, y: 1, width: width, height: min(fitted.height, place.frame.height - 2))
            time.frame = CGRect(x: inset, y: title.frame.maxY, width: width, height: time.font.lineHeight)
        }
    }
}
#endif
