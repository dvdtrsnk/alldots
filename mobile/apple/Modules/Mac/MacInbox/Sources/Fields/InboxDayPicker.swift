import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// A month to pick a day from, with today, tomorrow and a week from now at hand. The arrows move by days and weeks, and
/// Return picks.
struct InboxDayPicker: View {

    // MARK: - Dependencies
    /// The day the field holds, `YYYY-MM-DD`.
    let day: String?
    /// Called with the picked day, or nil when the person gave up.
    let onPick: (String?) -> Void

    // MARK: - State
    /// The day the arrows are on; its month is the one shown.
    @State private var cursor: Date
    private let calendar = InboxMonth.calendar

    // MARK: - Init
    init(day: String?, onPick: @escaping (String?) -> Void) {
        self.day = day.map { String($0.prefix(10)) }
        self.onPick = onPick
        _cursor = State(initialValue: day.flatMap { IsoDay.date(from: String($0.prefix(10))) } ?? .now)
    }

    // MARK: - Body
    var body: some View {
        VStack(spacing: 6) {
            HStack(spacing: 2) {
                quick("inbox.today", daysFromNow: 0)
                quick("inbox.tomorrow", daysFromNow: 1)
                quick("inbox.nextWeek", daysFromNow: 7)
                Spacer(minLength: 0)
            }
            HStack(spacing: 2) {
                Text(verbatim: cursor.formatted(.dateTime.month(.wide).year()))
                    .font(MacTypography.bodyStrong)
                    .padding(.leading, 6)
                Spacer()
                turn("chevron.left", label: "inbox.month.previous", by: -1)
                turn("chevron.right", label: "inbox.month.next", by: 1)
            }
            LazyVGrid(columns: Array(repeating: GridItem(.fixed(30), spacing: 1), count: 7), spacing: 1) {
                ForEach(InboxMonth.weekdays, id: \.self) { name in
                    Text(verbatim: name).font(.system(size: 10.5, weight: .medium)).foregroundStyle(.tertiary)
                        .frame(height: 18)
                }
                ForEach(InboxMonth.days(around: cursor), id: \.self) { date in cell(date) }
            }
        }
        .padding(10)
        .background { InboxPopoverKeys(takesFocus: true) { take($0) } }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacInboxIdentifiers.picker + ".day")
    }
}

// MARK: - Subviews
private extension InboxDayPicker {

    func cell(_ date: Date) -> some View {
        let iso = IsoDay.string(from: date)
        let isPicked = iso == day
        let isToday = calendar.isDateInToday(date)
        let isStrong = isPicked || isToday
        let radius = MacMetrics.Radius.small
        let isInMonth = calendar.isDate(date, equalTo: cursor, toGranularity: .month)
        return Button { onPick(iso) } label: {
            Text(verbatim: "\(calendar.component(.day, from: date))")
                .font(.system(size: 12.5, weight: isStrong ? .semibold : .regular))
                .monospacedDigit()
                .foregroundStyle(color(isPicked: isPicked, isToday: isToday, isInMonth: isInMonth))
                .frame(width: 30, height: 26)
                .background(isPicked ? Theme.Colors.selection : .clear, in: .rect(cornerRadius: radius))
                .macRow(isSelected: calendar.isDate(date, inSameDayAs: cursor) && !isPicked, radius: radius)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text(verbatim: date.formatted(date: .complete, time: .omitted)))
        .accessibilityAddTraits(isPicked ? .isSelected : [])
    }

    func color(isPicked: Bool, isToday: Bool, isInMonth: Bool) -> AnyShapeStyle {
        if isPicked { return AnyShapeStyle(.white) }
        if isToday { return AnyShapeStyle(Theme.Colors.today) }
        return isInMonth ? AnyShapeStyle(.primary) : AnyShapeStyle(.tertiary)
    }

    func quick(_ title: LocalizedStringKey, daysFromNow days: Int) -> some View {
        Button { onPick(IsoDay.string(from: calendar.date(byAdding: .day, value: days, to: .now) ?? .now)) } label: {
            Text(title, bundle: .module)
        }
        .macButton(.quiet)
    }

    func turn(_ symbol: String, label: LocalizedStringKey, by months: Int) -> some View {
        Button { move(.month, by: months) } label: { Image(systemName: symbol) }
            .macButton(.rowIcon)
            .macHelp(Text(label, bundle: .module))
    }

    func take(_ key: InboxPopoverKeys.Key) -> Bool {
        switch key {
        case .previous: move(.weekOfYear, by: -1)
        case .next: move(.weekOfYear, by: 1)
        case .left: move(.day, by: -1)
        case .right: move(.day, by: 1)
        case .submit: onPick(IsoDay.string(from: cursor))
        case .escape: onPick(nil)
        }
        return true
    }

    func move(_ unit: Calendar.Component, by count: Int) {
        cursor = calendar.date(byAdding: unit, value: count, to: cursor) ?? cursor
    }
}

/// The days of a month as a calendar page: six weeks from a Monday on.
enum InboxMonth {

    static var calendar: Calendar {
        var calendar = Calendar.current
        calendar.firstWeekday = 2
        return calendar
    }

    static var weekdays: [String] {
        let names = calendar.shortStandaloneWeekdaySymbols
        return Array(names[1...] + names[..<1])
    }

    static func days(around date: Date) -> [Date] {
        guard let month = calendar.dateInterval(of: .month, for: date),
              let start = calendar.dateInterval(of: .weekOfYear, for: month.start)?.start else { return [] }
        return (0..<42).compactMap { calendar.date(byAdding: .day, value: $0, to: start) }
    }
}
