import MacKit
import SwiftUI

/// A small month to look a day up in and go there: the present day on a red disc, the shown one on a grey one. Its own
/// arrows turn it without moving the calendar.
struct CalendarMiniMonth: View {

    // MARK: - Dependencies
    let day: CalDay
    let today: CalDay
    let choose: (CalDay) -> Void

    // MARK: - State
    @State private var turned: CalDay?

    private var month: CalDay { turned ?? day.firstOfMonth }

    // MARK: - Body
    var body: some View {
        VStack(spacing: 6) {
            HStack(spacing: 0) {
                Text(verbatim: "\(CalendarFormats.month(month)) \(month.parts.year)")
                    .font(MacTypography.bodyStrong)
                Spacer()
                turn("chevron.left", by: -1, label: "calendar.previousMonth")
                turn("chevron.right", by: 1, label: "calendar.nextMonth")
            }
            CalendarMonthGrid(
                month: month, today: today, selected: day, numberSize: 11, marks: { _ in 0 }, showsOthers: true,
                click: { day, _ in choose(day) }
            )
            .frame(height: 22 * 7)
        }
        .onChange(of: day) { turned = nil }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacCalendarIdentifiers.miniMonth)
    }

    private func turn(_ symbol: String, by months: Int, label: LocalizedStringKey) -> some View {
        Button { turned = month.adding(months: months) } label: { Image(systemName: symbol) }
            .buttonStyle(.plain)
            .font(.system(size: 10, weight: .semibold))
            .foregroundStyle(.secondary)
            .frame(width: 22, height: 20)
            .contentShape(.rect)
            .macHelp(Text(label, bundle: .module))
    }
}

/// The days of a month in seven columns under the initials of the weekdays, drawn in one go. The more there is on a
/// day, the stronger its cell is shaded.
struct CalendarMonthGrid: View {

    // MARK: - Dependencies
    let month: CalDay
    let today: CalDay
    let selected: CalDay?
    let numberSize: CGFloat
    let marks: (CalDay) -> Int
    /// Whether the days of the months beside it fill the first and the last week.
    let showsOthers: Bool
    /// A day was clicked, once or twice in a row.
    let click: (CalDay, Int) -> Void
    @State private var hovered: CalDay?

    // MARK: - Body
    var body: some View {
        GeometryReader { proxy in
            Canvas { context, size in draw(in: context, size: size) }
                .contentShape(.rect)
                .gesture(SpatialTapGesture(count: 2).onEnded { tap($0.location, in: proxy.size, count: 2) })
                .simultaneousGesture(SpatialTapGesture().onEnded { tap($0.location, in: proxy.size, count: 1) })
                .onContinuousHover { phase in
                    hovered = if case .active(let place) = phase { day(at: place, in: proxy.size) } else { nil }
                }
                .accessibilityChildren {
                    ZStack(alignment: .topLeading) {
                        ForEach(days, id: \.number) { day in
                            let index = day - month.monday
                            let cell = CGSize(
                                width: proxy.size.width / 7, height: proxy.size.height / CGFloat(Self.rows)
                            )
                            Button(CalendarFormats.fullDay(day)) { click(day, 1) }
                                .accessibilityIdentifier(MacCalendarIdentifiers.gridDay(day.key))
                                .frame(width: cell.width, height: cell.height)
                                .position(
                                    x: (CGFloat(index % 7) + 0.5) * cell.width,
                                    y: (CGFloat(index / 7) + 1.5) * cell.height
                                )
                        }
                    }
                }
        }
    }

    private var days: [CalDay] { (0..<month.monthLength).map { month + $0 } }

    /// The initials and six weeks, so that every month is as tall as any other.
    private static let rows = 7

    private func day(at place: CGPoint, in size: CGSize) -> CalDay? {
        let column = Int(place.x / size.width * 7)
        let row = Int(place.y / size.height * CGFloat(Self.rows)) - 1
        guard (0..<7).contains(column), (0..<6).contains(row) else { return nil }
        let day = month.monday + row * 7 + column
        return showsOthers || day.isSameMonth(as: month) ? day : nil
    }

    private func tap(_ place: CGPoint, in size: CGSize, count: Int) {
        day(at: place, in: size).map { click($0, count) }
    }

    private func draw(in context: GraphicsContext, size: CGSize) {
        let cell = CGSize(width: size.width / 7, height: size.height / CGFloat(Self.rows))
        for weekday in 1...7 {
            let initial = Text(verbatim: CalendarFormats.weekdayInitial(weekday))
                .font(.system(size: numberSize - 1.5))
                .foregroundStyle(.tertiary)
            context.draw(initial, at: CGPoint(x: (CGFloat(weekday) - 0.5) * cell.width, y: cell.height / 2))
        }
        for index in 0..<42 {
            let day = month.monday + index
            let isOfMonth = day.isSameMonth(as: month)
            guard isOfMonth || showsOthers else { continue }
            let center = CGPoint(
                x: (CGFloat(index % 7) + 0.5) * cell.width, y: (CGFloat(index / 7) + 1.5) * cell.height
            )
            draw(day, isOfMonth: isOfMonth, at: center, cell: cell, in: context)
        }
    }

    private func draw(_ day: CalDay, isOfMonth: Bool, at center: CGPoint, cell: CGSize, in context: GraphicsContext) {
        let side = min(cell.width, cell.height) - 1.5
        let disc = CGRect(x: center.x - side / 2, y: center.y - side / 2, width: side, height: side)
        let count = isOfMonth ? marks(day) : 0
        if count > 0 {
            let tile = CGRect(
                x: center.x - cell.width / 2 + 1, y: center.y - cell.height / 2 + 1, width: cell.width - 2,
                height: cell.height - 2
            )
            let strength = min(0.08 + Double(count - 1) * 0.07, 0.5)
            context.fill(
                Path(roundedRect: tile, cornerRadius: 3), with: .color(Color(nsColor: .systemOrange).opacity(strength))
            )
        }
        if day == today {
            context.fill(Path(ellipseIn: disc), with: .color(Color(nsColor: CalendarPalette.today)))
        } else if day == selected {
            context.fill(Path(ellipseIn: disc), with: .color(.primary.opacity(0.14)))
        } else if day == hovered {
            context.fill(Path(ellipseIn: disc), with: .color(.primary.opacity(0.06)))
        }
        let style: AnyShapeStyle = if day == today {
            AnyShapeStyle(.white)
        } else if !isOfMonth {
            AnyShapeStyle(.quaternary)
        } else {
            AnyShapeStyle(day.isWeekend ? HierarchicalShapeStyle.secondary : .primary)
        }
        let number = Text(verbatim: "\(day.parts.day)")
            .font(.system(size: numberSize, weight: day == today ? .semibold : .regular))
            .foregroundStyle(style)
        context.draw(number, at: center)
    }
}
