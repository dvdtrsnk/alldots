import CoreKit
import DesignSystem
import SwiftUI

/// The form of an automatic task: its name, when it runs and what Semp has to do. The text is edited here and the
/// shared ViewModel saves it; the form stays open until the server took it, with the field it refused named under that
/// field. A rule of a kind the app does not edit is only named. A person who lost the right to edit while the form was
/// open cannot save it any more, but finds what they typed.
struct SempTaskFormSheet: View {

    // MARK: - Dependencies
    let form: SempTaskForm
    let canSave: Bool
    let send: (SempTaskAction) -> Void

    // MARK: - State
    @State private var name: String
    @State private var task: String
    /// Nil for a rule the app does not edit.
    @State private var rule: SempTaskRuleDraft?

    // MARK: - Init
    init(form: SempTaskForm, canSave: Bool, send: @escaping (SempTaskAction) -> Void) {
        self.form = form
        self.canSave = canSave
        self.send = send
        _name = State(initialValue: form.name)
        _task = State(initialValue: form.task)
        _rule = State(initialValue: form.rule.map(SempTaskRuleDraft.init))
    }

    // MARK: - Body
    var body: some View {
        NavigationStack {
            Form {
                if let failure {
                    Section { Text(failure, bundle: .module).foregroundStyle(Theme.Colors.destructive) }
                }
                nameSection
                ruleSection
                taskSection
            }
            .formStyle(.grouped)
            .disabled(form.saving)
            .clearsFloatingControls()
            .navigationTitle(
                Text(form.taskId == nil ? "semp.agent.form.new" : "semp.agent.form.edit", bundle: .module)
            )
            .inlineNavigationTitle()
            .toolbar {
                PlainToolbarItem(placement: .cancellationAction) {
                    Button { send(.closeForm) } label: { Text("semp.agent.form.cancel", bundle: .module) }
                        .disabled(form.saving)
                        .accessibilityIdentifier(SempIdentifiers.taskFormCancel)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button { send(.saveForm(name: name, task: task, rule: rule?.rule)) } label: {
                        Text("semp.agent.form.save", bundle: .module)
                    }
                    .disabled(form.saving || !canSave)
                    .accessibilityIdentifier(SempIdentifiers.taskFormSave)
                }
            }
        }
        .interactiveDismissDisabled(form.saving)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(SempIdentifiers.taskForm)
    }
}

// MARK: - Subviews
private extension SempTaskFormSheet {

    /// Why the form cannot be saved, or was not.
    var failure: LocalizedStringKey? {
        guard canSave else { return "semp.agent.form.readOnly" }
        return form.failed ? "semp.agent.form.failed" : nil
    }

    var nameSection: some View {
        Section {
            TextField(text: $name) { Text("semp.agent.form.name", bundle: .module) }
                .textInput(.prose)
                .accessibilityIdentifier(SempIdentifiers.taskFormName)
        } footer: {
            refusal(of: .name, "semp.agent.form.refused.name")
        }
    }

    @ViewBuilder var ruleSection: some View {
        Section {
            if let draft = Binding($rule) {
                ruleFields(draft)
            } else {
                Text(form.ruleLabel)
            }
        } header: {
            Text("semp.agent.form.rule", bundle: .module)
        } footer: {
            VStack(alignment: .leading, spacing: 4) {
                if rule == nil { Text("semp.agent.form.rule.fixed", bundle: .module) }
                refusal(of: .rule, "semp.agent.form.refused.rule")
            }
        }
    }

    var taskSection: some View {
        Section {
            TextField(text: $task, axis: .vertical) { Text("semp.agent.form.task.placeholder", bundle: .module) }
                .textInput(.prose)
                .lineLimit(4...12)
                .accessibilityIdentifier(SempIdentifiers.taskFormTask)
        } header: {
            Text("semp.agent.form.task", bundle: .module)
        } footer: {
            refusal(of: .task, "semp.agent.form.refused.task")
        }
    }

    @ViewBuilder
    func refusal(of field: SempTaskField, _ message: LocalizedStringKey) -> some View {
        if form.refusal == field {
            Text(message, bundle: .module)
                .foregroundStyle(Theme.Colors.destructive)
                .accessibilityIdentifier(SempIdentifiers.taskFormRefusal)
        }
    }
}

// MARK: - Rule
private extension SempTaskFormSheet {

    @ViewBuilder
    func ruleFields(_ draft: Binding<SempTaskRuleDraft>) -> some View {
        Picker(selection: draft.kind) {
            ForEach(SempTaskRuleDraft.Kind.allCases, id: \.self) { kind in Text(kind.title).tag(kind) }
        } label: {
            Text("semp.agent.form.repeat", bundle: .module)
        }
        .accessibilityIdentifier(SempIdentifiers.taskFormKind)
        switch draft.wrappedValue.kind {
        case .dailyTime:
            timeField(draft.time)
        case .weekly:
            weekdayChips(draft)
            timeField(draft.time)
        case .everyDays:
            Stepper(value: draft.days, in: 1...3_650) {
                Text(
                    String(
                        format: String(localized: "semp.agent.form.days", bundle: .module),
                        locale: .current,
                        draft.wrappedValue.days
                    )
                )
            }
            .accessibilityIdentifier(SempIdentifiers.taskFormDays)
            timeField(draft.time)
        case .interval:
            Picker(selection: draft.minutes) {
                ForEach(SempTaskRuleDraft.intervals(including: draft.wrappedValue.minutes), id: \.self) { minutes in
                    Text(SempTaskRuleDraft.intervalText(minutes: minutes)).tag(minutes)
                }
            } label: {
                Text("semp.agent.form.interval", bundle: .module)
            }
            .accessibilityIdentifier(SempIdentifiers.taskFormInterval)
        }
    }

    func timeField(_ time: Binding<String>) -> some View {
        DatePicker(
            selection: Binding(
                get: { ClockTime.date(from: time.wrappedValue) ?? .now },
                set: { time.wrappedValue = ClockTime.string(from: $0) }
            ),
            displayedComponents: .hourAndMinute
        ) {
            Text("semp.agent.form.time", bundle: .module)
        }
        .accessibilityIdentifier(SempIdentifiers.taskFormTime)
    }

    func weekdayChips(_ draft: Binding<SempTaskRuleDraft>) -> some View {
        HStack(spacing: Theme.Spacing.small) {
            ForEach(SempTaskRuleDraft.weekdaysInOrder(), id: \.self) { weekday in
                let selected = draft.wrappedValue.weekdays.contains(weekday)
                Button { draft.wrappedValue.toggle(weekday: weekday) } label: {
                    Text(SempTaskRuleDraft.weekdayName(weekday, short: true))
                        .font(.footnote.weight(.semibold))
                        .frame(maxWidth: .infinity, minHeight: 36)
                        .background(selected ? Color.accentColor : Color.secondary.opacity(0.15), in: Capsule())
                        .foregroundStyle(selected ? Color.white : Color.primary)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(Text(SempTaskRuleDraft.weekdayName(weekday, short: false)))
                .accessibilityAddTraits(selected ? .isSelected : [])
                .accessibilityIdentifier(SempIdentifiers.taskFormWeekdayPrefix + "\(weekday)")
            }
        }
    }
}

// MARK: - Preview
#Preview("New weekly task, rule refused") {
    SempTaskFormSheet(
        form: SempTaskForm(
            taskId: nil,
            name: "Monday overview",
            task: "Write what is due this week.",
            rule: .weekly(weekdays: [], time: "08:00"),
            ruleLabel: "",
            refusal: .rule
        ),
        canSave: true,
        send: { _ in }
    )
}

#Preview("A rule the app does not edit") {
    SempTaskFormSheet(
        form: SempTaskForm(
            taskId: "h1",
            name: "New invoice",
            task: "Check the amount.",
            rule: nil,
            ruleLabel: "When an invoice arrives"
        ),
        canSave: true,
        send: { _ in }
    )
}
