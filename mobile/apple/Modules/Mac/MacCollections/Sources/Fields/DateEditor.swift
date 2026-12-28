import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// A date: a field to type it into, a month to pick it from, and shortcuts to today and to no date. The week starts
/// on Monday.
struct DateEditor: View {

    // MARK: - Dependencies
    /// The picked day, `YYYY-MM-DD` or longer.
    let selected: String?
    /// Hands over the picked day and the one it replaces, nil for none: a typed day replaces the one the typing began
    /// over, any other the one the month shows.
    let pick: (_ day: String?, _ shown: String?) -> Void

    // MARK: - State
    @State private var draft = ""
    /// The day `draft` began as.
    @State private var original: String?
    @State private var month = Date()
    @FocusState private var isFocused: Bool
    private let format = FieldFormat()

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            TextField(text: $draft) { Text("editor.date.placeholder", bundle: .module) }
                .textFieldStyle(.roundedBorder)
                .focused($isFocused)
                .macInitialFocus($isFocused)
                .onSubmit { submit() }
                .accessibilityIdentifier(MacCollectionsIdentifiers.editorText)
            header
            grid
            Divider()
            HStack(spacing: 2) {
                Button { pick(format.iso(from: Date()), selected) } label: { Text("date.today", bundle: .module) }
                    .accessibilityIdentifier(MacCollectionsIdentifiers.editorToday)
                Spacer()
                if selected != nil {
                    Button { pick(nil, selected) } label: { Text("field.clear", bundle: .module) }
                        .accessibilityIdentifier(MacCollectionsIdentifiers.editorClear)
                }
            }
            .macButton(.quiet)
        }
        .padding(12)
        .onAppear {
            original = selected
            draft = selected.map(format.dayDraft) ?? ""
            month = selected.flatMap(format.date(fromISO:)) ?? Date()
        }
    }
}

// MARK: - Subviews
private extension DateEditor {

    var header: some View {
        HStack(spacing: 0) {
            Text(month, format: .dateTime.month(.wide).year())
                .font(MacTypography.bodyStrong)
                .padding(.leading, 4)
            Spacer()
            Button { turn(-1) } label: { Image(systemName: "chevron.left") }
                .macHelp(Text("editor.date.previous", bundle: .module))
            Button { turn(1) } label: { Image(systemName: "chevron.right") }
                .macHelp(Text("editor.date.next", bundle: .module))
        }
        .macButton(.rowIcon)
    }

    var grid: some View {
        let days = MonthDays(of: month, calendar: Self.calendar)
        return Grid(horizontalSpacing: 0, verticalSpacing: 0) {
            GridRow {
                ForEach(Array(days.weekdays.enumerated()), id: \.offset) { _, name in
                    Text(verbatim: name).font(MacTypography.caption).foregroundStyle(.tertiary).frame(height: 22)
                }
            }
            ForEach(Array(days.weeks.enumerated()), id: \.offset) { _, week in
                GridRow { ForEach(week, id: \.self) { day in cell(day, in: days) } }
            }
        }
    }

    func cell(_ day: Date, in days: MonthDays) -> some View {
        let iso = format.iso(from: day)
        return DayCell(
            number: Self.calendar.component(.day, from: day),
            isSelected: selected.map { $0.prefix(10) == iso } ?? false,
            isToday: format.isToday(iso),
            isInMonth: days.contains(day)
        ) { pick(iso, selected) }
            .accessibilityLabel(Text(verbatim: format.fullDay(iso)))
            .accessibilityIdentifier(MacCollectionsIdentifiers.editorDayPrefix + iso)
    }

    static var calendar: Calendar {
        var calendar = IsoDay.calendar
        calendar.locale = .current
        calendar.firstWeekday = 2
        return calendar
    }

    func turn(_ months: Int) {
        month = Self.calendar.date(byAdding: .month, value: months, to: month) ?? month
    }

    func submit() {
        if draft.trimmingCharacters(in: .whitespaces).isEmpty {
            pick(nil, original)
        } else if let iso = FieldDraft.day(draft) {
            pick(iso, original)
        }
    }
}

/// One day of the month: a number, filled when picked, in the diary's gold when it is today.
private struct DayCell: View {

    // MARK: - Dependencies
    let number: Int
    let isSelected: Bool
    let isToday: Bool
    let isInMonth: Bool
    let action: () -> Void
    @State private var isHovering = false

    // MARK: - Body
    var body: some View {
        Button(action: action) {
            Text(verbatim: String(number))
                .font(.system(size: 12.5, weight: isMarked ? .semibold : .regular))
                .monospacedDigit()
                .foregroundStyle(color)
                .frame(maxWidth: .infinity)
                .frame(height: 28)
                .background {
                    Circle()
                        .fill(fill)
                        .frame(width: 27, height: 27)
                }
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .onHover { isHovering = $0 }
        .accessibilityAddTraits(isSelected ? .isSelected : [])
    }

    private var isMarked: Bool { isToday || isSelected }

    private var fill: Color {
        if isSelected { return MacColors.selection }
        return Color.primary.opacity(isHovering ? MacMetrics.Fill.hover : 0)
    }

    private var color: Color {
        if isSelected { return .white }
        if isToday { return Theme.Colors.today }
        return isInMonth ? .primary : Color.secondary.opacity(0.5)
    }
}

/// The days of a month in whole weeks, with the last days of the month before it and the first of the one after it.
struct MonthDays: Equatable {

    // MARK: - Properties
    let weeks: [[Date]]
    let weekdays: [String]
    private let first: Date
    private let next: Date

    // MARK: - Init
    init(of date: Date, calendar: Calendar) {
        let interval = calendar.dateInterval(of: .month, for: date) ?? DateInterval(start: date, duration: 0)
        first = interval.start
        next = interval.end
        let lead = (calendar.component(.weekday, from: interval.start) - calendar.firstWeekday + 7) % 7
        let length = calendar.dateComponents([.day], from: interval.start, to: interval.end).day ?? 0
        let count = (lead + length + 6) / 7
        weeks = (0..<count).map { week in
            (0..<7).compactMap { calendar.date(byAdding: .day, value: week * 7 + $0 - lead, to: interval.start) }
        }
        let names = calendar.veryShortStandaloneWeekdaySymbols
        weekdays = (0..<7).map { names[($0 + calendar.firstWeekday - 1) % 7] }
    }

    // MARK: - Methods
    func contains(_ day: Date) -> Bool { day >= first && day < next }
}
