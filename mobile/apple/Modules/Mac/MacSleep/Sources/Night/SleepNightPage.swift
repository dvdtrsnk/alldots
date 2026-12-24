import CoreKit
import MacKit
import SwiftUI

/// One night, edited like a schedule: bedtime and wake-up, its length against the goal, whether the alarm rings that
/// night, the triggers it runs, and going back to the plan. A change is written at once and only that night changes.
struct SleepNightPage: View {

    // MARK: - Dependencies
    private let night: String
    @StateObject private var store: SleepStore
    @Environment(\.macNavigator)
    private var navigator
    @Environment(\.macPagePlacement)
    private var placement

    // MARK: - State
    /// Counts the edits of a time field, which are written once the person pauses.
    @State private var edits = 0

    // MARK: - Init
    init(night: String, models: any ScreenModelFactory) {
        self.night = night
        _store = StateObject(wrappedValue: ScreenStore(models.makeSleep(night: night, startOnNight: true)))
    }

    // MARK: - Body
    var body: some View {
        content
            .macPage(
                title: "\(name) \u{00B7} \(SleepFormat.range(of: night) ?? night)",
                breadcrumb: [MacCrumb(MacDestination.sleep().kindTitle, destination: .sleep())],
                actions: { steps }
            )
            .macNotice(store.state.failureText) { store.send(.dismissSaveFailure) }
            .observing(store)
            .onAppear { store.send(.followChanges) }
            .task(id: edits) {
                guard edits > 0, (try? await Task.sleep(for: .milliseconds(600))) != nil else { return }
                commit()
            }
            .onDisappear { if edits > 0 { commit() } }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(MacSleepIdentifiers.nightPage)
    }
}

// MARK: - Subviews
private extension SleepNightPage {

    var state: SleepState { store.state }

    @ViewBuilder var content: some View {
        switch state.phase {
        case .loading: MacStatusView(.loading)
        case .failure(let failure): MacStatusView(.failure(failure) { store.send(.retry) })
        case .ready:
            MacReadingPage {
                VStack(alignment: .leading, spacing: 28) {
                    title
                    if let draft = state.nightDraft {
                        times(draft)
                        if !state.shortcutTriggers.isEmpty { triggers(alarmRings: draft.alarm) }
                    }
                    Button { navigator.follow(.sleep(), plain: .current) } label: {
                        Label { Text("sleep.night.openPlans", bundle: .module) } icon: {
                            Image(systemName: "bed.double")
                        }
                    }
                    .macButton(.quiet)
                    .padding(.leading, -6)
                    .accessibilityIdentifier(MacSleepIdentifiers.openPlans)
                }
            }
        }
    }

    var title: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(verbatim: name).font(placement == .tab ? MacTypography.pageTitle : .system(size: 21, weight: .bold))
            Text(verbatim: SleepFormat.range(of: night) ?? night)
                .font(MacTypography.body)
                .foregroundStyle(.secondary)
        }
    }

    /// Tonight, last night, or just a night.
    var name: String {
        if night == SleepFormat.day(Date()) { return String(localized: "sleep.night.today", bundle: .module) }
        if night == SleepFormat.night(SleepFormat.day(Date()), movedBy: -1) {
            return String(localized: "sleep.night.last", bundle: .module)
        }
        return String(localized: "sleep.night.other", bundle: .module)
    }

    func times(_ draft: SleepDraft) -> some View {
        VStack(alignment: .leading, spacing: 16) {
            SleepTimesEditor(draft: draft, isNight: true, send: store.send, onEnd: { edits += 1 }, options: {
                VStack(alignment: .leading, spacing: 6) {
                    Toggle(isOn: SleepBindings.showing(draft.alarm) { isOn in
                        store.write(.draft(.setAlarm(isOn: isOn)), .draft(.commitNight))
                    }) {
                        Text("sleep.editor.alarmToggle", bundle: .module)
                    }
                    .toggleStyle(.switch)
                    .controlSize(.small)
                    .accessibilityIdentifier(MacSleepIdentifiers.alarm)
                    if draft.alarm {
                        Text("sleep.phone.night", bundle: .module)
                            .font(MacTypography.caption)
                            .foregroundStyle(.secondary)
                    }
                }
            })
            Divider()
            HStack(alignment: .firstTextBaseline, spacing: 12) {
                Text(verbatim: hint).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 0)
                if state.night?.changed == true {
                    Button { reset() } label: { Text("sleep.night.reset", bundle: .module) }
                        .macButton(.second())
                        .fixedSize()
                        .accessibilityIdentifier(MacSleepIdentifiers.resetNight)
                }
            }
            .font(MacTypography.body)
        }
        .padding(18)
        .macCard()
    }

    /// The triggers with a switch each: off, the trigger skips this night only.
    func triggers(alarmRings: Bool) -> some View {
        SleepGroup("sleep.night.triggers", footer: "sleep.night.triggers.footer") {
            ForEach(state.shortcutTriggers) { trigger in
                let rings = alarmRings || trigger.anchor != .alarm
                let isSkipped = state.night?.skippedTriggerIds.contains(trigger.id) ?? false
                SleepRow(
                    symbol: trigger.kind == .custom ? "bolt.fill" : "moon.fill",
                    tint: trigger.kind == .custom ? .yellow : .indigo,
                    title: Text(verbatim: SleepTriggerText.shortcutName(of: trigger)),
                    subtitle: Text(verbatim: trigger.code)
                ) {
                    Toggle(isOn: SleepBindings.showing(rings && !isSkipped) { isOn in
                        store.write(.triggers(.setSkipped(id: trigger.id, skipped: !isOn)))
                    }) {
                        Text(verbatim: SleepTriggerText.shortcutName(of: trigger))
                    }
                    .disabled(!rings)
                    .accessibilityIdentifier(MacSleepIdentifiers.nightTriggerPrefix + trigger.code)
                }
            }
        }
    }

    @ViewBuilder var steps: some View {
        step(-1, "chevron.up", "sleep.night.previous", MacSleepIdentifiers.nightPrevious)
        step(1, "chevron.down", "sleep.night.next", MacSleepIdentifiers.nightNext)
    }

    func step(_ days: Int, _ symbol: String, _ title: LocalizedStringKey, _ identifier: String) -> some View {
        Button {
            if let other = SleepFormat.night(night, movedBy: days) { navigator.open(.sleep(night: other), .current) }
        } label: {
            Image(systemName: symbol)
        }
        .macHelp(Text(title, bundle: .module))
        .accessibilityIdentifier(identifier)
    }
}

// MARK: - Night
private extension SleepNightPage {

    func commit() {
        edits = 0
        store.write(.draft(.commitNight))
    }

    /// An edit that still waits to be written must not come after the way back to the plan.
    func reset() {
        edits = 0
        store.write(.resetNight)
    }

    /// Whether the night follows its plan, differs from it or has none, and when the reminder comes.
    var hint: String {
        let reminder = state.night?.reminderMinutes.map {
            String(
                format: String(localized: "sleep.night.hint.reminder", bundle: .module),
                locale: .current,
                SleepFormat.time($0)
            )
        }
        return [planHint, reminder].compactMap(\.self).joined(separator: " ")
    }

    var planHint: String {
        guard let night = state.night, let name = night.planName else {
            return String(localized: "sleep.night.hint.noPlan", bundle: .module)
        }
        let key: String.LocalizationValue = night.changed ? "sleep.night.hint.changed" : "sleep.night.hint.plan"
        return String(format: String(localized: key, bundle: .module), locale: .current, name)
    }
}

// MARK: - Preview
#Preview {
    let models = ScriptedScreenModelFactory()
    models.sleep = { _, _ in ScriptedSleepScreenModel(state: .previewNight) }
    return SleepNightPage(night: "2026-12-22", models: models).frame(width: 720, height: 560)
}

// MARK: - Preview state
extension SleepState {

    /// A night that differs from its plan.
    static let previewNight = SleepState(
        phase: .ready,
        night: SleepNightItem(
            night: "2026-12-22", planName: "Mon–Fri", bedMinutes: 1_380, wakeMinutes: 420, durationMinutes: 480,
            alarm: true, changed: true, reminderMinutes: 1_350
        ),
        nightDraft: SleepDraft(
            planId: nil, isNew: false, wakeDays: [], takenDays: [], bedMinutes: 1_380, wakeMinutes: 420,
            durationMinutes: 480, goalDifferenceMinutes: 0, meetsGoal: true, alarm: true, canSave: true,
            canDelete: false, stepMinutes: 5
        )
    )
}
