import CoreKit
import DesignSystem
import SwiftUI

/// Composes a task's own repeat: by its day or after completion, every n days, weeks, months or years, on chosen
/// weekdays, month days, the n-th weekday or a workday, on specific dates, skipping weekends, and when it ends. The
/// label and the next days update while it is edited; nothing is written until it is saved.
struct RepeatRuleEditorPage: View {

    // MARK: - Dependencies
    let state: ItemDetailsState
    let send: (ItemDetailsAction) -> Void
    let done: () -> Void

    // MARK: - State
    @State private var draft: RepeatRule
    @State private var ending: RepeatEnding
    @State private var pickedDates: Set<DateComponents>
    /// The repeat the editor opened with, which the rule replaces.
    @State private var revision: Int

    init(state: ItemDetailsState, send: @escaping (ItemDetailsAction) -> Void, done: @escaping () -> Void) {
        self.state = state
        self.send = send
        self.done = done
        let rule = RepeatRule.initial(state.repeats, rule: state.repeatRule, day: state.date ?? IsoDay.today())
        _draft = State(initialValue: rule)
        _ending = State(initialValue: rule.ending)
        _pickedDates = State(initialValue: Set(rule.dates.compactMap(RepeatRuleDraft.components)))
        _revision = State(initialValue: state.repeatRevision)
    }

    // MARK: - Body
    var body: some View {
        Form {
            Section {
                Picker(selection: afterCompletion) {
                    Text("repeat.editor.byDueDate", bundle: .module).tag(false)
                    Text("repeat.editor.afterCompletion", bundle: .module).tag(true)
                } label: {
                    Text("repeat.editor.basis", bundle: .module)
                }
                .pickerStyle(.segmented)
                .accessibilityIdentifier(TasksIdentifiers.repeatBasis)
                Picker(selection: frequency) {
                    ForEach(draft.frequencies, id: \.self) { option in
                        Text(RepeatRuleDraft.frequencyTitle(option)).tag(option)
                    }
                } label: {
                    Text("repeat.editor.frequency", bundle: .module)
                }
                .accessibilityIdentifier(TasksIdentifiers.repeatFrequency)
                if draft.frequency != .dates {
                    Stepper(value: $draft.interval, in: 1...draft.maxInterval) {
                        let every = RepeatRule(frequency: draft.frequency, interval: draft.interval)
                        Text(RepeatRuleFormatting.interval(every))
                    }
                    .accessibilityIdentifier(TasksIdentifiers.repeatInterval)
                }
            } footer: {
                if draft.afterCompletion {
                    Text("repeat.editor.afterCompletionHint", bundle: .module)
                }
            }
            if !draft.afterCompletion { patternSection }
            if draft.allowsSkippingWeekends {
                Section {
                    Toggle(isOn: $draft.skipWeekends) {
                        Text("repeat.editor.skipWeekends", bundle: .module)
                    }
                    .accessibilityIdentifier(TasksIdentifiers.repeatSkipWeekends)
                } footer: {
                    Text(draft.afterCompletion ? "repeat.editor.skipWeekendsMoves" : "repeat.editor.skipWeekendsDrops",
                         bundle: .module)
                }
            }
            if draft.frequency != .dates { endSection }
            previewSection
        }
        .navigationTitle(Text("repeat.custom", bundle: .module))
        .inlineNavigationTitle()
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                Button {
                    send(.setRepeatRule(normalized, revision: revision))
                    done()
                } label: {
                    Text("repeat.editor.save", bundle: .module)
                }
                .disabled(!normalized.isValid)
                .accessibilityIdentifier(TasksIdentifiers.repeatSave)
            }
        }
    }

    // MARK: - Sections
    @ViewBuilder private var patternSection: some View {
        switch draft.frequency {
        case .daily:
            EmptyView()
        case .weekly:
            Section {
                weekdayChips
            } header: {
                Text("repeat.editor.onWeekdays", bundle: .module)
            }
        case .monthly:
            Section {
                Picker(selection: $draft.monthPattern) {
                    Text("repeat.editor.month.days", bundle: .module).tag(RepeatRule.MonthPattern.days)
                    Text("repeat.editor.month.weekday", bundle: .module).tag(RepeatRule.MonthPattern.weekday)
                    Text("repeat.editor.month.workday", bundle: .module).tag(RepeatRule.MonthPattern.workday)
                } label: {
                    Text("repeat.editor.month.pattern", bundle: .module)
                }
                .pickerStyle(.segmented)
                .accessibilityIdentifier(TasksIdentifiers.repeatMonthPattern)
                switch draft.monthPattern {
                case .days: monthDayGrid
                case .weekday: ordinalAndWeekday
                case .workday:
                    Picker(selection: ordinal) {
                        Text("repeat.rule.workday.first", bundle: .module).tag(1)
                        Text("repeat.rule.workday.last", bundle: .module).tag(-1)
                    } label: {
                        Text("repeat.editor.month.workday", bundle: .module)
                    }
                }
            }
        case .yearly:
            Section {
                Picker(selection: month) {
                    ForEach(1...12, id: \.self) { month in
                        Text(RepeatRuleFormatting.monthName(month, calendar: .current, locale: .current)).tag(month)
                    }
                } label: {
                    Text("repeat.editor.month", bundle: .module)
                }
                Picker(selection: yearByWeekday) {
                    Text("repeat.editor.year.date", bundle: .module).tag(false)
                    Text("repeat.editor.month.weekday", bundle: .module).tag(true)
                } label: {
                    Text("repeat.editor.month.pattern", bundle: .module)
                }
                .pickerStyle(.segmented)
                if draft.ordinal != nil {
                    ordinalAndWeekday
                } else {
                    Picker(selection: yearDay) {
                        ForEach(1...daysInMonth(draft.month ?? 1), id: \.self) { day in Text("\(day)").tag(day) }
                    } label: {
                        Text("repeat.editor.year.day", bundle: .module)
                    }
                }
            }
        case .dates:
            Section {
                SpecificDatesPicker(pickedDates: $pickedDates, start: startDate, today: today)
            } footer: {
                Text("repeat.editor.datesHint", bundle: .module)
            }
        }
    }

    private var endSection: some View {
        Section {
            Picker(selection: endingBinding) {
                Text("repeat.editor.end.never", bundle: .module).tag(RepeatEnding.never)
                Text("repeat.editor.end.onDate", bundle: .module).tag(RepeatEnding.onDate)
                Text("repeat.editor.end.afterCount", bundle: .module).tag(RepeatEnding.afterCount)
            } label: {
                Text("repeat.editor.end", bundle: .module)
            }
            .accessibilityIdentifier(TasksIdentifiers.repeatEnd)
            switch ending {
            case .never:
                EmptyView()
            case .onDate:
                DatePicker(selection: untilDate, in: startDate..., displayedComponents: .date) {
                    Text("repeat.editor.end.until", bundle: .module)
                }
                .accessibilityIdentifier(TasksIdentifiers.repeatUntil)
            case .afterCount:
                Stepper(value: count, in: 1...999) {
                    Text(String(localized: "repeat.rule.count \(draft.count ?? 1)", bundle: .module))
                }
                .accessibilityIdentifier(TasksIdentifiers.repeatCount)
            }
        }
    }

    private var previewSection: some View {
        Section {
            ForEach(normalized.preview(from: start), id: \.self) { day in
                Text(WorkFormatting.longDayLabel(day, today: today))
                    .foregroundStyle(Theme.Colors.secondaryText)
            }
        } header: {
            Text(RepeatRuleFormatting.title(normalized))
                .textCase(nil)
                .font(.headline)
                .foregroundStyle(Color.primary)
                .accessibilityIdentifier(TasksIdentifiers.repeatSummary)
        } footer: {
            Text("repeat.editor.previewHint", bundle: .module)
        }
    }

    // MARK: - Controls
    private var weekdayChips: some View {
        HStack(spacing: Theme.Spacing.small) {
            ForEach(RepeatRuleDraft.isoWeekdays(), id: \.self) { weekday in
                let selected = draft.weekdays.contains(weekday)
                Button {
                    if selected { draft.weekdays.removeAll { $0 == weekday } } else { draft.weekdays.append(weekday) }
                } label: {
                    Text(RepeatRuleFormatting.weekdayName(weekday, short: true, calendar: .current, locale: .current))
                        .font(.footnote.weight(.semibold))
                        .frame(maxWidth: .infinity, minHeight: 36)
                        .background(selected ? Color.accentColor : Color.secondary.opacity(0.15), in: Capsule())
                        .foregroundStyle(selected ? Color.white : Color.primary)
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(selected ? .isSelected : [])
                .accessibilityIdentifier(TasksIdentifiers.repeatWeekdayPrefix + "\(weekday)")
            }
        }
    }

    private var monthDayGrid: some View {
        LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 4), count: 7), spacing: 4) {
            ForEach(Array(1...31) + [-1], id: \.self) { day in
                let selected = draft.monthDays.contains(day)
                Button {
                    if selected { draft.monthDays.removeAll { $0 == day } } else { draft.monthDays.append(day) }
                } label: {
                    Text(day == -1 ? String(localized: "repeat.editor.lastDayShort", bundle: .module) : "\(day)")
                        .font(.footnote.weight(.medium))
                        .frame(maxWidth: .infinity, minHeight: 32)
                        .background(selected ? Color.accentColor : Color.clear, in: Circle())
                        .foregroundStyle(selected ? Color.white : Color.primary)
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(selected ? .isSelected : [])
                .accessibilityIdentifier(TasksIdentifiers.repeatMonthDayPrefix + "\(day)")
            }
        }
    }

    @ViewBuilder private var ordinalAndWeekday: some View {
        Picker(selection: ordinal) {
            ForEach([1, 2, 3, 4, 5, -1], id: \.self) { value in
                Text(RepeatRuleFormatting.ordinalName(value)).tag(value)
            }
        } label: {
            Text("repeat.editor.ordinal", bundle: .module)
        }
        .accessibilityIdentifier(TasksIdentifiers.repeatOrdinal)
        Picker(selection: weekday) {
            ForEach(RepeatRuleDraft.isoWeekdays(), id: \.self) { weekday in
                Text(RepeatRuleFormatting.weekdayName(weekday, short: false, calendar: .current, locale: .current))
                    .tag(weekday)
            }
        } label: {
            Text("repeat.editor.weekday", bundle: .module)
        }
        .accessibilityIdentifier(TasksIdentifiers.repeatWeekday)
    }
}

// MARK: - Private
private extension RepeatRuleEditorPage {

    var today: String { IsoDay.today() }
    var start: String { state.date ?? today }
    var startDate: Date { IsoDay.date(from: start) ?? .now }

    /// The draft as it is saved.
    var normalized: RepeatRule {
        draft.normalized(ending: ending, dates: pickedDates.compactMap(RepeatRuleDraft.day), day: start)
    }

    // MARK: - Bindings
    var afterCompletion: Binding<Bool> {
        Binding(get: { draft.afterCompletion }, set: { value in
            draft = draft.withBasis(afterCompletion: value, day: start)
        })
    }

    var frequency: Binding<RepeatRule.Frequency> {
        Binding(get: { draft.frequency }, set: { value in
            draft = draft.switched(to: value, day: start)
        })
    }

    var ordinal: Binding<Int> {
        Binding(get: { draft.ordinal ?? 1 }, set: { draft.ordinal = $0 })
    }

    var weekday: Binding<Int> {
        Binding(get: { draft.weekday ?? 1 }, set: { draft.weekday = $0 })
    }

    var month: Binding<Int> {
        Binding(get: { draft.month ?? 1 }, set: { draft.month = $0 })
    }

    var yearDay: Binding<Int> {
        Binding(get: { min(draft.day ?? 1, daysInMonth(draft.month ?? 1)) }, set: { draft.day = $0 })
    }

    var yearByWeekday: Binding<Bool> {
        Binding(get: { draft.ordinal != nil }, set: { byWeekday in
            draft.ordinal = byWeekday ? (draft.ordinal ?? 1) : nil
            if byWeekday, draft.weekday == nil { draft.weekday = 1 }
        })
    }

    var endingBinding: Binding<RepeatEnding> {
        Binding(get: { ending }, set: { value in
            ending = value
            if value == .onDate, draft.until == nil {
                let monthLater = Calendar.current.date(byAdding: .month, value: 1, to: startDate) ?? startDate
                draft.until = IsoDay.string(from: monthLater)
            }
            if value == .afterCount, draft.count == nil { draft.count = 5 }
        })
    }

    var untilDate: Binding<Date> {
        Binding(
            get: { draft.until.flatMap { IsoDay.date(from: $0) } ?? startDate },
            set: { draft.until = IsoDay.string(from: $0) }
        )
    }

    var count: Binding<Int> {
        Binding(get: { draft.count ?? 1 }, set: { draft.count = $0 })
    }

    func daysInMonth(_ month: Int) -> Int { RepeatRule.daysInMonth(month) }
}
