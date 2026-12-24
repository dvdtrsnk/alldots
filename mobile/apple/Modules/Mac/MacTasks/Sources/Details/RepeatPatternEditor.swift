import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// On which days a weekly, monthly or yearly rule repeats: weekdays, days of the month, the n-th weekday, the first or
/// last workday, or a day of the year.
struct RepeatPatternEditor: View {

    // MARK: - Dependencies
    @Binding var draft: RepeatRule

    // MARK: - Body
    var body: some View {
        switch draft.frequency {
        case .daily, .dates: EmptyView()
        case .weekly: weekdays
        case .monthly: month
        case .yearly: year
        }
    }
}

// MARK: - Subviews
private extension RepeatPatternEditor {

    var weekdays: some View {
        HStack(spacing: 4) {
            ForEach(RepeatRuleDraft.isoWeekdays, id: \.self) { weekday in
                DayToggle(
                    title: RepeatRuleFormatting.weekdayName(weekday, short: true, calendar: .current, locale: .current),
                    isOn: draft.weekdays.contains(weekday),
                    identifier: MacTasksIdentifiers.repeatWeekdayPrefix + "\(weekday)"
                ) {
                    toggle(weekday, in: \.weekdays)
                }
            }
        }
    }

    @ViewBuilder var month: some View {
        Picker(selection: $draft.monthPattern) {
            Text("repeat.editor.month.days", bundle: .module).tag(RepeatRule.MonthPattern.days)
            Text("repeat.editor.month.weekday", bundle: .module).tag(RepeatRule.MonthPattern.weekday)
            Text("repeat.editor.month.workday", bundle: .module).tag(RepeatRule.MonthPattern.workday)
        } label: {
            Text("repeat.editor.pattern", bundle: .module)
        }
        .labelsHidden()
        .pickerStyle(.segmented)
        .accessibilityIdentifier(MacTasksIdentifiers.repeatMonthPattern)
        switch draft.monthPattern {
        case .days: monthDays
        case .weekday: ordinalAndWeekday
        case .workday:
            Picker(selection: ordinal) {
                Text("repeat.rule.workday.first", bundle: .module).tag(1)
                Text("repeat.rule.workday.last", bundle: .module).tag(-1)
            } label: {
                Text("repeat.editor.workday", bundle: .module)
            }
            .labelsHidden()
            .fixedSize()
            .accessibilityIdentifier(MacTasksIdentifiers.repeatOrdinal)
        }
    }

    var monthDays: some View {
        LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 4), count: 7), spacing: 4) {
            ForEach(Array(1...31) + [-1], id: \.self) { day in
                DayToggle(
                    title: day == -1 ? String(localized: "repeat.editor.lastDayShort", bundle: .module) : "\(day)",
                    isOn: draft.monthDays.contains(day),
                    identifier: MacTasksIdentifiers.repeatMonthDayPrefix + "\(day)"
                ) {
                    toggle(day, in: \.monthDays)
                }
            }
        }
    }

    @ViewBuilder var year: some View {
        HStack(spacing: 8) {
            Picker(selection: byWeekday) {
                Text("repeat.editor.year.date", bundle: .module).tag(false)
                Text("repeat.editor.month.weekday", bundle: .module).tag(true)
            } label: {
                Text("repeat.editor.pattern", bundle: .module)
            }
            .labelsHidden()
            .pickerStyle(.segmented)
            .fixedSize()
            .accessibilityIdentifier(MacTasksIdentifiers.repeatYearPattern)
            Picker(selection: Binding(get: { draft.month ?? 1 }, set: { draft.month = $0 })) {
                ForEach(1...12, id: \.self) { month in
                    Text(verbatim: RepeatRuleFormatting.monthName(month, calendar: .current, locale: .current))
                        .tag(month)
                }
            } label: {
                Text("repeat.editor.month", bundle: .module)
            }
            .labelsHidden()
            .fixedSize()
            .accessibilityIdentifier(MacTasksIdentifiers.repeatMonth)
            if draft.ordinal == nil {
                Picker(selection: yearDay) {
                    ForEach(1...RepeatRule.daysInMonth(draft.month ?? 1), id: \.self) { day in
                        Text(verbatim: "\(day)").tag(day)
                    }
                } label: {
                    Text("repeat.editor.day", bundle: .module)
                }
                .labelsHidden()
                .fixedSize()
                .accessibilityIdentifier(MacTasksIdentifiers.repeatYearDay)
            }
        }
        if draft.ordinal != nil { ordinalAndWeekday }
    }

    var ordinalAndWeekday: some View {
        HStack(spacing: 8) {
            Picker(selection: ordinal) {
                ForEach([1, 2, 3, 4, 5, -1], id: \.self) { value in
                    Text(verbatim: RepeatRuleFormatting.ordinalName(value)).tag(value)
                }
            } label: {
                Text("repeat.editor.ordinal", bundle: .module)
            }
            .labelsHidden()
            .fixedSize()
            .accessibilityIdentifier(MacTasksIdentifiers.repeatOrdinal)
            Picker(selection: Binding(get: { draft.weekday ?? 1 }, set: { draft.weekday = $0 })) {
                ForEach(RepeatRuleDraft.isoWeekdays, id: \.self) { weekday in
                    Text(verbatim: RepeatRuleFormatting.weekdayName(
                        weekday, short: false, calendar: .current, locale: .current
                    ))
                    .tag(weekday)
                }
            } label: {
                Text("repeat.editor.month.weekday", bundle: .module)
            }
            .labelsHidden()
            .fixedSize()
            .accessibilityIdentifier(MacTasksIdentifiers.repeatWeekday)
        }
    }
}

// MARK: - State
private extension RepeatPatternEditor {

    var ordinal: Binding<Int> { Binding(get: { draft.ordinal ?? 1 }, set: { draft.ordinal = $0 }) }

    var yearDay: Binding<Int> {
        Binding(
            get: { min(draft.day ?? 1, RepeatRule.daysInMonth(draft.month ?? 1)) },
            set: { draft.day = $0 }
        )
    }

    var byWeekday: Binding<Bool> {
        Binding(get: { draft.ordinal != nil }, set: { byWeekday in
            draft.ordinal = byWeekday ? (draft.ordinal ?? 1) : nil
            if byWeekday, draft.weekday == nil { draft.weekday = 1 }
        })
    }

    func toggle(_ day: Int, in days: WritableKeyPath<RepeatRule, [Int]>) {
        if draft[keyPath: days].contains(day) {
            draft[keyPath: days].removeAll { $0 == day }
        } else {
            draft[keyPath: days].append(day)
        }
    }
}

/// A day of a week or a month that is part of a rule or not.
private struct DayToggle: View {

    let title: String
    let isOn: Bool
    let identifier: String
    let toggle: () -> Void

    var body: some View {
        Button(action: toggle) {
            Text(verbatim: title)
                .font(MacTypography.caption.weight(.medium))
                .foregroundStyle(isOn ? Color.white : .primary)
                .frame(maxWidth: .infinity, minHeight: 26)
                .background(
                    isOn ? Theme.Colors.appAccent : Color.primary.opacity(MacMetrics.Fill.hover),
                    in: .rect(cornerRadius: MacMetrics.Radius.small)
                )
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(isOn ? .isSelected : [])
        .accessibilityIdentifier(identifier)
    }
}
