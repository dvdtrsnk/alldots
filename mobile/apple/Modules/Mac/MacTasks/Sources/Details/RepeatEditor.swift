import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// The popover of a task's repeat: the presets with the day each keeps, and on a second side a rule of the person's
/// own.
struct RepeatEditor: View {

    // MARK: - Dependencies
    let state: ItemDetailsState
    let send: (ItemDetailsAction) -> Void
    let close: () -> Void

    // MARK: - State
    @State private var isComposing: Bool

    // MARK: - Init
    init(state: ItemDetailsState, send: @escaping (ItemDetailsAction) -> Void, close: @escaping () -> Void) {
        self.state = state
        self.send = send
        self.close = close
        _isComposing = State(initialValue: state.repeats == .custom)
    }

    // MARK: - Body
    var body: some View {
        if isComposing {
            RepeatRuleEditor(state: state, back: { isComposing = false }, save: { rule in
                send(.setRepeatRule(rule))
                close()
            })
        } else {
            presets
        }
    }
}

// MARK: - Subviews
private extension RepeatEditor {

    var presets: some View {
        VStack(alignment: .leading, spacing: 1) {
            ForEach([TaskRepeat.never, .daily, .weekdays, .weekly, .monthly, .yearly], id: \.self) { option in
                PopoverRow(
                    isPicked: state.repeats == option,
                    identifier: MacTasksIdentifiers.repeatPresetPrefix + "\(option)",
                    action: {
                        send(.setRepeat(option))
                        close()
                    },
                    label: { Text(verbatim: RepeatRuleFormatting.presetTitle(option, on: state.date)) }
                )
            }
            PopoverDivider()
            PopoverRow(
                isPicked: state.repeats == .custom,
                identifier: MacTasksIdentifiers.repeatCustom,
                action: { isComposing = true },
                label: {
                    Text("repeat.custom", bundle: .module)
                    Image(systemName: "chevron.right").font(.system(size: 9, weight: .semibold))
                        .foregroundStyle(.tertiary)
                }
            )
            HintText(text: Text("details.repeat.hint", bundle: .module))
                .padding(.horizontal, 8)
                .padding(.vertical, 8)
        }
        .padding(8)
    }
}

/// Composes a repeat of the person's own: by the task's day or after it is done, every n days, weeks, months or years,
/// on which of them, without weekends, and until when. The sentence and the next days follow every change; nothing is
/// written until it is saved.
struct RepeatRuleEditor: View {

    // MARK: - Dependencies
    let state: ItemDetailsState
    let back: () -> Void
    let save: (RepeatRule) -> Void

    // MARK: - State
    @State private var draft: RepeatRule
    @State private var ending: RepeatRuleDraft.Ending
    @State private var pickedDates: Set<String>

    // MARK: - Init
    init(state: ItemDetailsState, back: @escaping () -> Void, save: @escaping (RepeatRule) -> Void) {
        self.state = state
        self.back = back
        self.save = save
        let rule = RepeatRuleDraft.initialRule(state)
        _draft = State(initialValue: rule)
        _ending = State(initialValue: RepeatRuleDraft.ending(of: rule))
        _pickedDates = State(initialValue: Set(rule.dates))
    }

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            header
            basis
            pattern
            if RepeatRuleDraft.allowsSkippingWeekends(draft) { weekends }
            if draft.frequency != .dates { end }
            Divider()
            preview
        }
        .controlSize(.small)
        .padding(14)
    }
}

// MARK: - Subviews
private extension RepeatRuleEditor {

    var header: some View {
        HStack(spacing: 4) {
            Button(action: back) { Image(systemName: "chevron.left") }
                .buttonStyle(.macIcon)
                .padding(.leading, -6)
                .macHelp(Text("details.repeat", bundle: .module))
                .accessibilityIdentifier(MacTasksIdentifiers.repeatBack)
            Text("repeat.custom", bundle: .module).font(MacTypography.bodyStrong)
            Spacer()
            Button { save(normalized) } label: { Text("repeat.editor.save", bundle: .module) }
                .buttonStyle(.macPrimary)
                .disabled(!RepeatRuleDraft.isValid(normalized))
                .accessibilityIdentifier(MacTasksIdentifiers.repeatSave)
        }
    }

    @ViewBuilder var basis: some View {
        line("repeat.editor.basis") {
            Picker(selection: afterCompletion) {
                Text("repeat.editor.byDueDate", bundle: .module).tag(false)
                Text("repeat.editor.afterCompletion", bundle: .module).tag(true)
            } label: {
                Text("repeat.editor.basis", bundle: .module)
            }
            .labelsHidden()
            .pickerStyle(.segmented)
            .accessibilityIdentifier(MacTasksIdentifiers.repeatBasis)
        }
        if draft.afterCompletion { HintText(text: Text("repeat.editor.afterCompletionHint", bundle: .module)) }
        line("repeat.editor.frequency") {
            Picker(selection: frequency) {
                ForEach(RepeatRuleDraft.frequencies(of: draft), id: \.self) { option in
                    Text(verbatim: RepeatRuleDraft.frequencyTitle(option)).tag(option)
                }
            } label: {
                Text("repeat.editor.frequency", bundle: .module)
            }
            .labelsHidden()
            .fixedSize()
            .accessibilityIdentifier(MacTasksIdentifiers.repeatFrequency)
        }
        if draft.frequency != .dates {
            line(nil) {
                Stepper(value: $draft.interval, in: 1...RepeatRuleDraft.maxInterval(draft.frequency)) {
                    Text(verbatim: RepeatRuleFormatting.interval(
                        RepeatRule(frequency: draft.frequency, interval: draft.interval)
                    ))
                }
                .fixedSize()
                .accessibilityIdentifier(MacTasksIdentifiers.repeatInterval)
            }
        }
    }

    @ViewBuilder var pattern: some View {
        if draft.frequency == .dates {
            MiniCalendar(selected: pickedDates, earliest: start) { day in
                if pickedDates.remove(day) == nil { pickedDates.insert(day) }
            }
            HintText(text: Text("repeat.editor.datesHint", bundle: .module))
        } else if !draft.afterCompletion {
            RepeatPatternEditor(draft: $draft)
        }
    }

    @ViewBuilder var weekends: some View {
        Toggle(isOn: $draft.skipWeekends) { Text("repeat.editor.skipWeekends", bundle: .module) }
            .toggleStyle(.checkbox)
            .accessibilityIdentifier(MacTasksIdentifiers.repeatSkipWeekends)
        HintText(text: Text(
            draft.afterCompletion ? "repeat.editor.skipWeekendsMoves" : "repeat.editor.skipWeekendsDrops",
            bundle: .module
        ))
    }

    @ViewBuilder var end: some View {
        line("repeat.editor.end") {
            Picker(selection: endingBinding) {
                Text("repeat.editor.end.never", bundle: .module).tag(RepeatRuleDraft.Ending.never)
                Text("repeat.editor.end.onDate", bundle: .module).tag(RepeatRuleDraft.Ending.onDate)
                Text("repeat.editor.end.afterCount", bundle: .module).tag(RepeatRuleDraft.Ending.afterCount)
            } label: {
                Text("repeat.editor.end", bundle: .module)
            }
            .labelsHidden()
            .fixedSize()
            .accessibilityIdentifier(MacTasksIdentifiers.repeatEnd)
            if ending == .afterCount {
                Stepper(value: Binding(get: { draft.count ?? 1 }, set: { draft.count = $0 }), in: 1...999) {
                    Text(verbatim: String(localized: "repeat.rule.count \(draft.count ?? 1)", bundle: .module))
                }
                .fixedSize()
                .accessibilityIdentifier(MacTasksIdentifiers.repeatCount)
            }
            if ending == .onDate, let until = draft.until {
                Text(verbatim: WorkFormatting.compactDay(until, today: IsoDay.today())).foregroundStyle(.secondary)
            }
        }
        if ending == .onDate {
            MiniCalendar(selected: Set([draft.until].compactMap { $0 }), earliest: start) { draft.until = $0 }
        }
    }

    var preview: some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(verbatim: RepeatRuleFormatting.title(normalized))
                .font(MacTypography.bodyStrong)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier(MacTasksIdentifiers.repeatSummary)
            if RepeatRuleDraft.isValid(normalized) {
                ForEach(RepeatRulePreview.days(normalized, from: start), id: \.self) { day in
                    Text(verbatim: WorkFormatting.longDayLabel(day, today: IsoDay.today()))
                        .font(MacTypography.caption)
                        .foregroundStyle(.secondary)
                }
            }
        }
    }

    /// A control with its name in a column of its own; nil goes on under the line above.
    func line(_ title: LocalizedStringKey?, @ViewBuilder content: () -> some View) -> some View {
        HStack(spacing: 8) {
            Group { if let title { Text(title, bundle: .module) } else { Color.clear } }
                .foregroundStyle(.secondary)
                .frame(width: 88, height: 18, alignment: .leading)
            content()
            Spacer(minLength: 0)
        }
    }
}

// MARK: - State
private extension RepeatRuleEditor {

    var start: String { state.date ?? IsoDay.today() }

    /// The draft as it is saved.
    var normalized: RepeatRule {
        RepeatRuleDraft.normalized(draft, ending: ending, pickedDates: pickedDates, start: start)
    }

    var afterCompletion: Binding<Bool> {
        Binding(get: { draft.afterCompletion }, set: { value in
            draft = RepeatRuleDraft.settingBasis(draft, afterCompletion: value, date: state.date)
        })
    }

    var frequency: Binding<RepeatRule.Frequency> {
        Binding(get: { draft.frequency }, set: { value in
            draft = RepeatRuleDraft.switched(draft, to: value, date: state.date)
            draft.interval = min(draft.interval, RepeatRuleDraft.maxInterval(value))
        })
    }

    var endingBinding: Binding<RepeatRuleDraft.Ending> {
        Binding(get: { ending }, set: { value in
            ending = value
            if value == .onDate, draft.until == nil {
                let first = IsoDay.date(from: start) ?? .now
                draft.until = IsoDay.string(from: IsoDay.calendar.date(byAdding: .month, value: 1, to: first) ?? first)
            }
            if value == .afterCount, draft.count == nil { draft.count = 5 }
        })
    }
}
