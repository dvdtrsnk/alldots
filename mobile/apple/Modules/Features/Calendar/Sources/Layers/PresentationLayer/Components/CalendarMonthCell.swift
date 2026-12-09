import CoreKit
import DesignSystem
import SwiftUI

/// One day of the month view, as the system Calendar's month shows it at the height a pinch gave its week: the day's
/// number and below it what is on the day. A compact week shows a line as long as the day's events last, in their
/// calendars' colours; a stacked one a bar for each item that fits; a detailed one each item that fits with its
/// title, those the room allows with the whole title and the time. Items that do not fit are counted below. What the
/// cell shows only shows; a tap anywhere on the cell opens the day, where its items are edited.
struct CalendarMonthCell: View {

    // MARK: - Dependencies
    let date: String
    let items: [CalendarItem]
    let today: String
    let selected: Bool
    /// A day from Monday to Friday; a weekend day is drawn dimmer.
    let isWeekday: Bool
    /// The height of the cell's week, which decides what the day shows and how much of it.
    let rowHeight: CGFloat
    /// The width of a day's column.
    let width: CGFloat
    let onOpen: () -> Void

    /// Where a change of zoom finds the places it moves between.
    @Environment(\.calendarZoomMeasures)
    private var zoomMeasures

    /// Where the day's number sits in its cell: its top and the size of the square it is centred in, as the system
    /// Calendar's compact month.
    static let digitTop: CGFloat = 8
    static let digitSize: CGFloat = 39
    /// The day's number, as the system Calendar's compact month sets it, and the room between it and the line.
    static let digitFontSize: CGFloat = 19
    static let lineGap: CGFloat = 7

    /// The height below the day's number that the items of a week `rowHeight` tall have.
    static func room(rowHeight: CGFloat) -> CGFloat {
        max(rowHeight - digitTop - digitSize - lineGap, 0)
    }

    // MARK: - Body
    var body: some View {
        VStack(spacing: Self.lineGap) {
            Text("\(CalendarDates.dayNumber(date))")
                .font(.system(size: Self.digitFontSize, weight: .semibold))
                .foregroundStyle(numberStyle)
                .frame(width: Self.digitSize, height: Self.digitSize)
                // Today's number is white on a disc in today's colour, as the day view's week strip shows it.
                .background { if date == today { Circle().fill(Theme.Colors.today) } }
                .measuresZoomFrame(if: selected) { zoomMeasures?.monthDay = $0 }
            CalendarDayItems(items: visible, rowHeight: rowHeight, width: width)
        }
        .padding(.top, Self.digitTop)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .overlay(alignment: .top) { Rectangle().fill(Color.secondary.opacity(0.25)).frame(height: 0.5) }
        .contentShape(Rectangle())
        .onTapGesture(perform: onOpen)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(CalendarDates.dayTitle(date))
        .accessibilityAddTraits(.isButton)
        .accessibilityIdentifier(CalendarIdentifiers.day(date))
    }
}

// MARK: - Private
private extension CalendarMonthCell {

    var visible: [CalendarItem] {
        items.filter { $0.kind != .trace && $0.kind != .sleep }
    }

    var numberStyle: AnyShapeStyle {
        if date == today { return AnyShapeStyle(Color.white) }
        return isWeekday ? AnyShapeStyle(.primary) : AnyShapeStyle(.secondary)
    }
}

/// What is on a day, drawn as the system Calendar draws it at the height of its week, each item one shape that
/// changes with the height: a stretch of a line in a compact week, a bar in a stacked one, a label with its title in
/// a detailed one. When the week passes from one to another the shapes move and grow into their new places, the line
/// parting into bars and the bars widening into labels as their titles fade in, as the system Calendar's do.
struct CalendarDayItems: View {

    let items: [CalendarItem]
    let rowHeight: CGFloat
    let width: CGFloat

    var body: some View {
        let density = CalendarMonthZoom.density(rowHeight)
        let room = CalendarMonthCell.room(rowHeight: rowHeight)
        let layout = CalendarDayLayout(items: items, density: density, room: room, rowHeight: rowHeight, width: width)
        ZStack(alignment: .topLeading) {
            ForEach(items.indices, id: \.self) { index in
                shape(items[index], place: layout.places[index], density: density)
            }
            CalendarDayMore(hidden: layout.hidden)
                .frame(width: width)
                .offset(y: layout.moreY)
                .opacity(density == .compact ? 0 : 1)
        }
        .animation(.smooth(duration: CalendarDayLayout.changeDuration), value: layout.arrangement)
        .frame(width: width, height: room, alignment: .topLeading)
        .accessibilityHidden(true)
    }

    func shape(_ item: CalendarItem, place: CalendarDayLayout.Place, density: CalendarMonthZoom.Density) -> some View {
        UnevenRoundedRectangle(cornerRadii: place.corners, style: .continuous)
            .fill(item.tint.opacity(place.strength))
            .overlay(alignment: .topLeading) {
                if density == .details {
                    label(item, isWhole: place.isWhole, inset: CalendarDayLayout.textInset(for: place))
                        .frame(width: place.frame.width, height: place.frame.height, alignment: .topLeading)
                        .clipped()
                        .transition(.opacity)
                }
            }
            .frame(width: place.frame.width, height: place.frame.height)
            .offset(x: place.frame.minX, y: place.frame.minY)
            .opacity(place.isShown ? 1 : 0)
    }

    func label(_ item: CalendarItem, isWhole: Bool, inset: CGFloat) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(item.displayTitle)
                .lineLimit(isWhole ? 3 : 1)
                .minimumScaleFactor(isWhole ? CalendarDayLayout.smallestFontSize / CalendarDayLayout.fontSize : 1)
                .truncationMode(.tail)
            if isWhole, let time = item.startText {
                Text(time)
                    .opacity(0.7)
                    .lineLimit(1)
                    .minimumScaleFactor(0.6)
            }
        }
        .font(.system(size: CalendarDayLayout.fontSize, weight: .semibold))
        .foregroundStyle(item.tint)
        .padding(.horizontal, inset)
        .padding(.top, 1)
        .fixedSize(horizontal: false, vertical: true)
    }
}

/// Where each item of a day lies under the day's number, and how it is drawn, at the height of its week.
struct CalendarDayLayout {

    /// One item's shape.
    struct Place: Equatable {
        var frame: CGRect
        var corners: RectangleCornerRadii
        /// How strongly the item's colour fills the shape.
        var strength: Double
        var isShown: Bool
        /// The title on up to two lines and the time, rather than the title on one line.
        var isWhole: Bool
    }

    /// What decides which item is where and drawn how, but not how large: a change of it is animated, a change of
    /// the height alone follows the fingers.
    struct Arrangement: Equatable {
        let density: CalendarMonthZoom.Density
        let shown: Int
        let whole: Int
    }

    let places: [Place]
    let hidden: Int
    let moreY: CGFloat
    let arrangement: Arrangement

    /// How many items of the `steps` they take each show in `room`, the count of those left out below them.
    private static func fit(_ steps: [CGFloat], room: CGFloat) -> Int {
        guard steps.reduce(0, +) > room else { return steps.count }
        var shown = 0
        var used: CGFloat = 0
        while shown < steps.count, used + steps[shown] + CalendarDayMore.height <= room {
            used += steps[shown]
            shown += 1
        }
        return shown
    }

    init(items: [CalendarItem], density: CalendarMonthZoom.Density, room: CGFloat, rowHeight: CGFloat,
         width: CGFloat) {
        switch density {
        case .compact:
            let widths = CalendarDayLine.widths(hours: items.map(CalendarDayLine.hours), cellWidth: width,
                                                rowHeight: rowHeight)
            places = Self.line(widths, width: width)
            hidden = 0
            moreY = 0
            arrangement = Arrangement(density: density, shown: items.count, whole: 0)
        case .stacked:
            // The bars thicken as the week grows, but as many show as at the height a stacked week rests at.
            let shown = CalendarDayFit.count(
                items.count,
                room: CalendarMonthCell.room(rowHeight: CalendarMonthZoom.stackedHeight),
                line: CalendarDayBars.pitch(rowHeight: CalendarMonthZoom.stackedHeight),
                more: CalendarDayMore.height
            )
            let height = CalendarDayBars.height(rowHeight: rowHeight)
            let pitch = height + CalendarDayBars.gap
            let margin = CalendarDayLine.margin
            places = items.indices.map { index in
                // An item that does not fit lies under the last bar that does.
                let row = CGFloat(min(index, max(shown - 1, 0)))
                let frame = CGRect(x: margin, y: row * pitch, width: max(width - margin * 2, 0), height: height)
                return Place(frame: frame, corners: .uniform(height / 2), strength: CalendarDayBars.strength,
                             isShown: index < shown, isWhole: false)
            }
            hidden = items.count - shown
            moreY = CGFloat(shown) * pitch
            arrangement = Arrangement(density: density, shown: shown, whole: 0)
        case .details:
            // An all-day item is a capsule on one line without a time; any other is a card with its title and its
            // start, always whole. As many as fit show, the rest counted below.
            let steps = items.map { ($0.allDay ? Self.lineHeight : Self.wholeHeight) + Self.pitch - Self.lineHeight }
            let shown = Self.fit(steps, room: room)
            var top: CGFloat = 0
            places = items.indices.map { index in
                let isAllDay = items[index].allDay
                let height = isAllDay ? Self.lineHeight : Self.wholeHeight
                defer { if index < shown { top += steps[index] } }
                return Place(frame: CGRect(x: 2, y: top, width: max(width - 4, 0), height: height),
                             corners: .uniform(isAllDay ? height / 2 : 4), strength: 0.25, isShown: index < shown,
                             isWhole: !isAllDay)
            }
            hidden = items.count - shown
            moreY = top
            let whole = items.prefix(shown).filter { !$0.allDay }.count
            arrangement = Arrangement(density: density, shown: shown, whole: whole)
        }
    }

    /// The stretches of a compact day's line, side by side in the middle of the day, rounded at its two ends.
    static func line(_ widths: [CGFloat], width: CGFloat) -> [Place] {
        var left = (width - widths.reduce(0, +)) / 2
        let radius = CalendarDayLine.height / 2
        return widths.indices.map { index in
            let corners = RectangleCornerRadii(
                topLeading: index == 0 ? radius : 0,
                bottomLeading: index == 0 ? radius : 0,
                bottomTrailing: index == widths.count - 1 ? radius : 0,
                topTrailing: index == widths.count - 1 ? radius : 0
            )
            defer { left += widths[index] }
            return Place(frame: CGRect(x: left, y: 0, width: widths[index], height: CalendarDayLine.height),
                         corners: corners, strength: CalendarDayLine.strength, isShown: true, isWhole: false)
        }
    }

    /// How far a title starts from the side of its shape: further in a capsule, whose end curves away.
    static func textInset(for place: Place) -> CGFloat {
        place.corners.topLeading > 5 ? 7 : 3
    }

    /// How long the items take to move to their places when the week changes what it shows.
    static let changeDuration: Double = 0.2
    static let fontSize: CGFloat = 11
    /// How small a whole card's title is made to show entire.
    static let smallestFontSize: CGFloat = 8
    /// The height of an item on one line, and from its top to the next item's top.
    static let lineHeight: CGFloat = 17
    static let pitch: CGFloat = 19
    /// The height of an item with its title on two lines and its time.
    static let wholeHeight: CGFloat = 44
}

/// What a compact week draws for a day: a capsule 6 points tall that grows 6 points for every hour the day's items
/// last (an item shorter than an hour, all-day or without a time counts as an hour, so one alone is a dot), each item a
/// stretch of it in its calendar's colour at half strength. A day fuller than the cell is wide shows the same shares in
/// the width there is.
enum CalendarDayLine {

    /// The width of each item's stretch: `pointsPerHour` for every hour, the whole line no wider than the cell without
    /// its margins, the items keeping their shares when it is cut down. As a compact week grows towards a stacked one
    /// the line widens with it, to the whole cell at the stacked height, from where it parts into bars. Nothing for a
    /// cell with no room.
    static func widths(hours: [Double], cellWidth: CGFloat, rowHeight: CGFloat) -> [CGFloat] {
        let total = hours.reduce(0, +)
        let room = max(cellWidth - margin * 2, 0)
        guard total > 0 else { return hours.map { _ in 0 } }
        let compact = min(CGFloat(total) * pointsPerHour, room)
        let growth = (rowHeight - CalendarMonthZoom.compactHeight)
            / (CalendarMonthZoom.stackedHeight - CalendarMonthZoom.compactHeight)
        let width = compact + (room - compact) * min(max(growth, 0), 1)
        return hours.map { width * CGFloat($0 / total) }
    }

    /// How long an item lasts on its day, in hours, at least one.
    static func hours(_ item: CalendarItem) -> Double {
        guard !item.allDay, let start = item.startMinutes, let end = item.endMinutes, end > start else { return 1 }
        return max(Double(end - start) / 60, 1)
    }

    static let height: CGFloat = 6
    static let pointsPerHour: CGFloat = 6
    static let strength = 0.5
    /// The room the line leaves at each side of the cell, however full the day is.
    static let margin: CGFloat = 4
}

/// The bars of a stacked week: 6 points tall at the height a stacked week rests at, a fifth of a point thicker for
/// every point the week grows, 3 points apart, as the system Calendar draws them.
enum CalendarDayBars {

    static func height(rowHeight: CGFloat) -> CGFloat {
        baseHeight + (rowHeight - CalendarMonthZoom.stackedHeight) * growth
    }

    /// From the top of a bar to the top of the next.
    static func pitch(rowHeight: CGFloat) -> CGFloat {
        height(rowHeight: rowHeight) + gap
    }

    static let baseHeight: CGFloat = 6
    static let growth: CGFloat = 0.2
    static let gap: CGFloat = 3
    static let strength = 0.8
}

/// How many more items a day has than it shows, as `+3`; nothing when it shows them all.
struct CalendarDayMore: View {

    let hidden: Int

    var body: some View {
        if hidden >= 1 {
            Text(String(format: String(localized: "calendar.month.more", bundle: .module), locale: .current, hidden))
                .font(.system(size: 10, weight: .medium))
                .foregroundStyle(.secondary)
                .frame(maxWidth: .infinity)
                .frame(height: Self.height)
        }
    }

    static let height: CGFloat = 12
}

/// How a day of the month fits its items into the room under its number.
enum CalendarDayFit {

    /// How many of `total` items fit in `room` at `line` points each, leaving `more` points for the count of the
    /// others when not all of them fit.
    static func count(_ total: Int, room: CGFloat, line: CGFloat, more: CGFloat) -> Int {
        guard line > 0, total > 0 else { return 0 }
        if CGFloat(total) * line <= room { return total }
        return min(max(Int(((room - more) / line).rounded(.down)), 0), total)
    }

    /// How many of the `shown` items, from the first, the `spare` room lets grow by `growth` points each.
    static func whole(_ shown: Int, spare: CGFloat, growth: CGFloat) -> Int {
        guard growth > 0, spare > 0 else { return 0 }
        return min(Int((spare / growth).rounded(.down)), shown)
    }
}

private extension RectangleCornerRadii {

    static func uniform(_ radius: CGFloat) -> Self {
        Self(topLeading: radius, bottomLeading: radius, bottomTrailing: radius, topTrailing: radius)
    }
}
