import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// The schedules, a card for each with its days, bedtime and wake-up, and the editor of the one that is open, which
/// takes the place of its card. Nothing is written until the person saves it.
struct SleepSchedules: View {

    // MARK: - Dependencies
    @ObservedObject var store: SleepStore

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                SleepHeader("sleep.schedule.title")
                Spacer()
                if store.state.editor == nil {
                    Button { edit(nil) } label: {
                        Label { Text("sleep.schedule.add", bundle: .module) } icon: { Image(systemName: "plus") }
                    }
                    .buttonStyle(.macQuiet)
                    .accessibilityIdentifier(MacSleepIdentifiers.addPlan)
                }
            }
            if let editor = store.state.editor {
                SleepScheduleEditor(draft: editor, store: store)
            }
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 250), spacing: 10, alignment: .top)], spacing: 10) {
                ForEach(shownPlans) { plan in
                    SleepScheduleCard(plan: plan, canOpen: store.state.editor == nil) { edit(plan.id) }
                }
            }
        }
    }

    private var shownPlans: [SleepPlanItem] {
        store.state.plans.filter { $0.id != store.state.editor?.planId }
    }

    private func edit(_ id: String?) {
        store.send(.draft(.editPlan(planID: id)))
    }
}

/// One schedule. A click opens its editor.
private struct SleepScheduleCard: View {

    // MARK: - Dependencies
    let plan: SleepPlanItem
    let canOpen: Bool
    let open: () -> Void
    @State private var isHovering = false
    private var isLit: Bool { isHovering && canOpen }

    // MARK: - Body
    var body: some View {
        Button(action: open) {
            VStack(alignment: .leading, spacing: 10) {
                HStack {
                    Text(verbatim: SleepFormat.days(plan.wakeDays))
                        .font(MacTypography.bodyStrong)
                        .foregroundStyle(Theme.Colors.sleep)
                    Spacer()
                    Image(systemName: "pencil")
                        .foregroundStyle(.secondary)
                        .opacity(isLit ? 1 : 0)
                        .accessibilityHidden(true)
                }
                HStack(alignment: .top, spacing: 26) {
                    time("bed.double.fill", Theme.Colors.sleep, "sleep.editor.bed", plan.bedMinutes, isStrong: true)
                    time(
                        "alarm", .secondary, plan.alarm ? "sleep.editor.alarm" : "sleep.editor.wakeNoAlarm",
                        plan.wakeMinutes, isStrong: plan.alarm
                    )
                }
                Text(verbatim: SleepFormat.duration(plan.durationMinutes))
                    .font(MacTypography.caption)
                    .foregroundStyle(.secondary)
            }
            .padding(14)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Color.primary.opacity(isLit ? 0.03 : 0))
            .sleepCard()
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .disabled(!canOpen)
        .macHover($isHovering)
        .help(Text("sleep.schedule.edit", bundle: .module))
        .accessibilityIdentifier(MacSleepIdentifiers.planPrefix + plan.id)
    }

    private func time(
        _ symbol: String,
        _ tint: Color,
        _ title: LocalizedStringKey,
        _ minutes: Int,
        isStrong: Bool
    ) -> some View {
        VStack(alignment: .leading, spacing: 1) {
            HStack(spacing: 4) {
                Image(systemName: symbol).foregroundStyle(tint).accessibilityHidden(true)
                Text(title, bundle: .module).foregroundStyle(.secondary)
            }
            .font(MacTypography.caption)
            Text(verbatim: SleepFormat.time(minutes))
                .font(.system(size: 26, weight: .semibold, design: .rounded).monospacedDigit())
                .foregroundStyle(isStrong ? .primary : .secondary)
        }
    }
}

/// The editor that adds or changes one schedule: the days it is active, bedtime and wake-up on the dial, the alarm,
/// and deleting it.
private struct SleepScheduleEditor: View {

    // MARK: - Dependencies
    let draft: SleepDraft
    @ObservedObject var store: SleepStore

    // MARK: - State
    @State private var isConfirmingDelete = false

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 20) {
            HStack(spacing: 8) {
                Text(draft.isNew ? "sleep.editor.addTitle" : "sleep.editor.editTitle", bundle: .module)
                    .font(MacTypography.sectionTitle)
                Spacer()
                buttons
            }
            SleepDays(draft: draft) { store.send(.draft(.toggleDay($0))) }
            SleepTimesEditor(draft: draft, isNight: false, send: store.send) {
                HStack(spacing: 16) {
                    Toggle(isOn: SleepBindings.showing(draft.alarm) { store.send(.draft(.setAlarm(isOn: $0))) }) {
                        Text("sleep.editor.alarmToggle", bundle: .module)
                    }
                    .toggleStyle(.switch)
                    .controlSize(.small)
                    .accessibilityIdentifier(MacSleepIdentifiers.alarm)
                    if draft.canDelete { deleteButton }
                }
            }
        }
        .padding(18)
        .sleepCard()
        .onMacKeyDown { press in
            guard press.key == .escape, press.isPlain else { return false }
            store.send(.draft(.discard))
            return true
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacSleepIdentifiers.editor)
    }
}

// MARK: - Subviews
private extension SleepScheduleEditor {

    @ViewBuilder var buttons: some View {
        Button { store.send(.draft(.discard)) } label: { Text("sleep.cancel", bundle: .module) }
            .buttonStyle(.macQuiet)
            .accessibilityIdentifier(MacSleepIdentifiers.editorCancel)
        Button {
            // A new plan is named after its days, which the page writes in the person's language.
            store.write(.draft(.confirm(newPlanName: SleepFormat.days(draft.wakeDays))))
        } label: {
            Text(draft.isNew ? "sleep.editor.add" : "sleep.save", bundle: .module)
        }
        .buttonStyle(.macPrimary)
        .disabled(!draft.canSave)
        .accessibilityIdentifier(MacSleepIdentifiers.editorConfirm)
    }

    var deleteButton: some View {
        Button(role: .destructive) { isConfirmingDelete = true } label: {
            Text("sleep.editor.delete", bundle: .module).foregroundStyle(Theme.Colors.destructive)
        }
        .buttonStyle(.macQuiet)
        .accessibilityIdentifier(MacSleepIdentifiers.deletePlan)
        .confirmationDialog(Text("sleep.editor.delete.confirm", bundle: .module), isPresented: $isConfirmingDelete) {
            Button(role: .destructive) { store.write(.draft(.deletePlan)) } label: {
                Text("sleep.editor.delete", bundle: .module)
            }
            Button(role: .cancel) {} label: { Text("sleep.cancel", bundle: .module) }
        }
    }
}

/// The seven days of the week: a filled one is in the schedule, a dot under one marks a day another schedule holds,
/// which picking takes over.
private struct SleepDays: View {

    // MARK: - Dependencies
    let draft: SleepDraft
    let toggle: (Int) -> Void

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("sleep.editor.days", bundle: .module).font(MacTypography.groupHeader).foregroundStyle(.secondary)
            HStack(spacing: 8) {
                ForEach(1...7, id: \.self, content: day)
            }
        }
    }

    private func day(_ day: Int) -> some View {
        let isSelected = draft.wakeDays.contains(day)
        let isTaken = !isSelected && draft.takenDays.contains(day)
        return Button { toggle(day) } label: {
            VStack(spacing: 4) {
                Text(verbatim: SleepFormat.weekdayShort(day))
                    .font(MacTypography.bodyStrong)
                    .foregroundStyle(isSelected ? Color.white : Color.primary)
                    .frame(width: 34, height: 34)
                    .background(isSelected ? Theme.Colors.appAccent : Color.primary.opacity(0.06), in: .circle)
                Circle().fill(Color.secondary).frame(width: 4, height: 4).opacity(isTaken ? 1 : 0)
            }
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .macHelp(Text(verbatim: name(day, isTaken: isTaken)))
        .accessibilityAddTraits(isSelected ? .isSelected : [])
        .accessibilityIdentifier(MacSleepIdentifiers.dayPrefix + String(day))
    }

    private func name(_ day: Int, isTaken: Bool) -> String {
        guard isTaken else { return SleepFormat.weekdayLong(day) }
        let format = String(localized: "sleep.editor.day.otherPlan", bundle: .module)
        return String(format: format, locale: .current, SleepFormat.weekdayLong(day))
    }
}
