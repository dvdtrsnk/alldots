import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// A month to pick a day from, with the week starting on Monday: today in the app's gold, the picked days on the
/// accent. The arrows beside its title turn the months and the circle between them goes back to today.
struct MiniCalendar: View {

    // MARK: - Dependencies
    /// The picked days, `yyyy-MM-dd`; more than one only where several can be picked.
    let selected: Set<String>
    /// The first day that can be picked.
    var earliest: String?
    /// The day the arrow keys are on, where the owner has them.
    var cursor: String?
    let pick: (String) -> Void

    // MARK: - State
    /// Any day of the month shown.
    @State private var shown: String

    // MARK: - Init
    init(
        selected: Set<String>,
        earliest: String? = nil,
        cursor: String? = nil,
        pick: @escaping (String) -> Void
    ) {
        self.selected = selected
        self.earliest = earliest
        self.cursor = cursor
        self.pick = pick
        _shown = State(initialValue: selected.min() ?? max(IsoDay.today(), earliest ?? ""))
    }

    // MARK: - Body
    var body: some View {
        let month = MonthGrid(containing: shown)
        VStack(spacing: 4) {
            header(month)
            Grid(horizontalSpacing: 0, verticalSpacing: 1) {
                GridRow {
                    ForEach(Array(MonthGrid.weekdayInitials().enumerated()), id: \.offset) { _, name in
                        Text(verbatim: name)
                            .font(.system(size: 10, weight: .medium))
                            .foregroundStyle(.tertiary)
                            .frame(maxWidth: .infinity)
                            .frame(height: 18)
                    }
                }
                .accessibilityHidden(true)
                ForEach(month.weeks, id: \.first) { week in
                    GridRow { ForEach(week, id: \.self) { cell($0, in: month) } }
                }
            }
        }
        .onChange(of: selected) { old, new in
            // A day picked beside the calendar shows its month.
            if let day = new.subtracting(old).first, new.count == 1 { shown = day }
        }
        .onChange(of: cursor) { _, day in if let day { shown = day } }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacTasksIdentifiers.miniCalendar)
    }
}

// MARK: - Subviews
private extension MiniCalendar {

    func header(_ month: MonthGrid) -> some View {
        HStack(spacing: 0) {
            Text(verbatim: month.title)
                .font(MacTypography.bodyStrong)
                .padding(.leading, 7)
                .accessibilityAddTraits(.isHeader)
            Spacer()
            turn("chevron.left", "calendar.previousMonth", MacTasksIdentifiers.miniCalendarPrevious) {
                shown = month.shifted(by: -1)
            }
            turn("circle.fill", "calendar.today", MacTasksIdentifiers.miniCalendarToday, size: 6) {
                shown = IsoDay.today()
            }
            turn("chevron.right", "calendar.nextMonth", MacTasksIdentifiers.miniCalendarNext) {
                shown = month.shifted(by: 1)
            }
        }
    }

    func turn(
        _ symbol: String,
        _ label: LocalizedStringKey,
        _ identifier: String,
        size: CGFloat = 10,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.system(size: size, weight: .semibold))
                .foregroundStyle(.secondary)
                .frame(width: 22, height: 22)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .macRow()
        .macHelp(Text(label, bundle: .module))
        .accessibilityIdentifier(identifier)
    }

    func cell(_ day: String, in month: MonthGrid) -> some View {
        MiniCalendarDay(
            day: day,
            isSelected: selected.contains(day),
            isToday: day == IsoDay.today(),
            isCursor: day == cursor,
            isInMonth: month.contains(day),
            isEnabled: earliest.map { day >= $0 } ?? true,
            pick: { pick(day) }
        )
    }
}

/// One day of the month.
private struct MiniCalendarDay: View {

    // MARK: - Dependencies
    let day: String
    let isSelected: Bool
    let isToday: Bool
    let isCursor: Bool
    let isInMonth: Bool
    let isEnabled: Bool
    let pick: () -> Void
    @State private var isHovering = false

    // MARK: - Body
    var body: some View {
        Button(action: pick) {
            Text(verbatim: String(MonthGrid.dayNumber(day)))
                .font(.system(size: 12, weight: weight).monospacedDigit())
                .foregroundStyle(foreground)
                .frame(width: 26, height: 24)
                .background(fill, in: .rect(cornerRadius: MacMetrics.Radius.small))
                .overlay {
                    RoundedRectangle(cornerRadius: MacMetrics.Radius.small)
                        .strokeBorder(Theme.Colors.selection, lineWidth: isCursor ? 1.5 : 0)
                }
                .frame(maxWidth: .infinity)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .disabled(!isEnabled)
        .onHover { isHovering = $0 }
        .accessibilityLabel(Text(verbatim: WorkFormatting.longDayLabel(day, today: IsoDay.today())))
        .accessibilityAddTraits(isSelected ? .isSelected : [])
        .accessibilityIdentifier(MacTasksIdentifiers.miniCalendarDayPrefix + day)
    }

    private var weight: Font.Weight {
        let stands = isToday || isSelected
        return stands ? .semibold : .regular
    }

    private var foreground: Color {
        if isSelected { return .white }
        if !isEnabled { return .primary.opacity(0.2) }
        if isToday { return Theme.Colors.today }
        return .primary.opacity(isInMonth ? 1 : 0.35)
    }

    private var fill: Color {
        if isSelected { return Theme.Colors.selection }
        guard isHovering, isEnabled else { return .clear }
        return .primary.opacity(MacMetrics.Fill.hover)
    }
}

/// The weeks that hold a month, Monday first, always six so that turning the months moves nothing under it.
struct MonthGrid: Equatable {

    // MARK: - Properties
    let title: String
    let weeks: [[String]]
    /// `yyyy-MM`.
    private let month: String
    private let first: Date

    // MARK: - Init
    init(containing day: String, locale: Locale = .current) {
        var calendar = IsoDay.calendar
        calendar.locale = locale
        let date = IsoDay.date(from: day) ?? .now
        let start = calendar.date(from: calendar.dateComponents([.year, .month], from: date)) ?? date
        first = start
        month = String(IsoDay.string(from: start).prefix(7))
        let name = start.formatted(
            Date.FormatStyle(locale: locale, calendar: calendar).month(.wide).year()
        )
        title = name.prefix(1).uppercased(with: locale) + name.dropFirst()
        let lead = (calendar.component(.weekday, from: start) + 5) % 7
        weeks = (0..<6).map { week in
            (0..<7).map { column in
                let offset = week * 7 + column - lead
                return IsoDay.string(from: calendar.date(byAdding: .day, value: offset, to: start) ?? start)
            }
        }
    }

    // MARK: - Methods
    func contains(_ day: String) -> Bool { day.hasPrefix(month) }

    /// The first day of the month `months` later.
    func shifted(by months: Int) -> String {
        IsoDay.string(from: IsoDay.calendar.date(byAdding: .month, value: months, to: first) ?? first)
    }

    static func day(_ day: String, movedBy days: Int) -> String {
        guard let date = IsoDay.date(from: day) else { return day }
        return IsoDay.calendar.date(byAdding: .day, value: days, to: date).map(IsoDay.string(from:)) ?? day
    }

    static func dayNumber(_ day: String) -> Int { Int(day.suffix(2)) ?? 0 }

    /// The shortest names of the weekdays, Monday first.
    static func weekdayInitials(locale: Locale = .current) -> [String] {
        var calendar = Calendar(identifier: .gregorian)
        calendar.locale = locale
        let names = calendar.veryShortStandaloneWeekdaySymbols
        return Array(names.dropFirst() + names.prefix(1))
    }
}
