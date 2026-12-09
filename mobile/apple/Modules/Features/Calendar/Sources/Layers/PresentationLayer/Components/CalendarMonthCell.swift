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
    let onOpen: () -> Void

    /// Where a change of zoom finds the places it moves between.
    @Environment(\.calendarZoomMeasures)
    private var zoomMeasures

    /// Where the day's number sits in its cell: its top and the size of the square it is centred in, as the system
    /// Calendar's compact month.
    static let digitTop: CGFloat = 8
    static let digitSize: CGFloat = 39

    // MARK: - Body
    var body: some View {
        VStack(spacing: Self.lineGap) {
            Text("\(CalendarDates.dayNumber(date))")
                .font(.system(size: Self.digitFontSize, weight: .semibold))
                .foregroundStyle(numberStyle)
                .frame(width: Self.digitSize, height: Self.digitSize)
                .measuresZoomFrame(if: selected) { zoomMeasures?.monthDay = $0 }
            items(in: CalendarMonthZoom.density(rowHeight))
            Spacer(minLength: 0)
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

// MARK: - Subviews
private extension CalendarMonthCell {

    @ViewBuilder
    func items(in density: CalendarMonthZoom.Density) -> some View {
        switch density {
        case .compact:
            CalendarDayLine(items: visible)
        case .stacked:
            CalendarDayBars(items: visible, room: room)
        case .details:
            CalendarDayDetails(items: visible, room: room)
        }
    }

    /// The height below the day's number that the items have.
    var room: CGFloat {
        max(rowHeight - Self.digitTop - Self.digitSize - Self.lineGap, 0)
    }
}

// MARK: - Private
private extension CalendarMonthCell {

    /// The day's number, as the system Calendar's compact month sets it, and the room between it and the line.
    static let digitFontSize: CGFloat = 19
    static let lineGap: CGFloat = 7

    var visible: [CalendarItem] {
        items.filter { $0.kind != .trace && $0.kind != .sleep }
    }

    var numberStyle: AnyShapeStyle {
        if date == today { return AnyShapeStyle(Theme.Colors.today) }
        return isWeekday ? AnyShapeStyle(.primary) : AnyShapeStyle(.secondary)
    }
}

/// What is on a day, as the system Calendar's compact month draws it: a capsule 6 points tall that grows 6 points for
/// every hour the day's items last (an item shorter than an hour, all-day or without a time counts as an hour, so one
/// alone is a dot), each item a stretch of it in its calendar's colour at half strength. A day fuller than the cell is
/// wide shows the same shares in the width there is. Nothing when the day is empty.
struct CalendarDayLine: View {

    let items: [CalendarItem]

    var body: some View {
        let hours = items.map(Self.hours)
        let total = hours.reduce(0, +)
        if total > 0 {
            GeometryReader { proxy in
                let widths = Self.widths(hours: hours, cellWidth: proxy.size.width)
                HStack(spacing: 0) {
                    ForEach(items.indices, id: \.self) { index in
                        Rectangle()
                            .fill(items[index].tint.opacity(Self.strength))
                            .frame(width: widths[index])
                    }
                }
                .frame(width: widths.reduce(0, +), height: Self.height)
                .clipShape(.capsule)
                .frame(maxWidth: .infinity)
            }
            .frame(height: Self.height)
            .accessibilityHidden(true)
        }
    }

    /// The width of each item's stretch: `pointsPerHour` for every hour, the whole line no wider than the cell without
    /// its margins, the items keeping their shares when it is cut down. Nothing for a cell with no room.
    static func widths(hours: [Double], cellWidth: CGFloat) -> [CGFloat] {
        let total = hours.reduce(0, +)
        let room = max(cellWidth - margin * 2, 0)
        guard total > 0 else { return hours.map { _ in 0 } }
        let width = min(CGFloat(total) * pointsPerHour, room)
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

/// What is on a day of a stacked week, as the system Calendar draws it: a bar in its calendar's colour for each item
/// that fits in `room`, one under another, and below them how many more there are.
struct CalendarDayBars: View {

    let items: [CalendarItem]
    let room: CGFloat

    var body: some View {
        let shown = CalendarDayFit.count(items.count, room: room, line: Self.pitch, more: CalendarDayMore.height)
        VStack(spacing: Self.pitch - Self.height) {
            ForEach(items.prefix(shown), id: \.identity) { item in
                Capsule()
                    .fill(item.tint.opacity(Self.strength))
                    .frame(height: Self.height)
                    .padding(.horizontal, CalendarDayLine.margin)
            }
            CalendarDayMore(hidden: items.count - shown)
        }
        .accessibilityHidden(true)
    }

    static let height: CGFloat = 5
    /// From the top of a bar to the top of the next.
    static let pitch: CGFloat = 9
    static let strength = 0.8
}

/// What is on a day of a detailed week, as the system Calendar sets it: as many items as fit in `room` on a line each,
/// then, as long as the room allows, the first of them with the title on up to two lines and the time; below them
/// how many more there are.
struct CalendarDayDetails: View {

    let items: [CalendarItem]
    let room: CGFloat

    var body: some View {
        let shown = CalendarDayFit.count(items.count, room: room, line: Self.pitch, more: CalendarDayMore.height)
        let whole = CalendarDayFit.whole(
            shown,
            spare: room - CGFloat(shown) * Self.pitch - (shown < items.count ? CalendarDayMore.height : 0),
            growth: Self.wholeHeight - Self.lineHeight
        )
        VStack(spacing: Self.pitch - Self.lineHeight) {
            ForEach(Array(items.prefix(shown).enumerated()), id: \.element.identity) { index, item in
                label(item, isWhole: index < whole)
            }
            CalendarDayMore(hidden: items.count - shown)
        }
        .padding(.horizontal, 2)
        .accessibilityHidden(true)
    }

    func label(_ item: CalendarItem, isWhole: Bool) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(item.displayTitle)
                .lineLimit(isWhole ? 2 : 1)
                .truncationMode(.tail)
            if isWhole, let time = item.timeText {
                Text(time)
                    .opacity(0.7)
                    .lineLimit(1)
            }
        }
        .font(.system(size: Self.fontSize, weight: .semibold))
        .foregroundStyle(item.tint)
        .frame(maxWidth: .infinity, minHeight: Self.lineHeight, maxHeight: isWhole ? Self.wholeHeight : Self.lineHeight,
               alignment: .topLeading)
        .padding(.horizontal, 3)
        .background(item.tint.opacity(0.25), in: .rect(cornerRadius: 4))
        .clipped()
    }

    static let fontSize: CGFloat = 11
    /// The height of an item on one line, and from its top to the next item's top.
    static let lineHeight: CGFloat = 17
    static let pitch: CGFloat = 19
    /// The height of an item with its title on two lines and its time.
    static let wholeHeight: CGFloat = 44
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
