import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// The sleep plan: its switch, the nights around today, the schedules with the editor of one, the goal and the
/// preparation, the alarm and the triggers of Apple Shortcuts. A schedule is written with its
/// own button, every other change at once.
struct SleepPlanPage: View {

    // MARK: - Dependencies
    private let models: any ScreenModelFactory
    @StateObject private var store: SleepStore

    // MARK: - Init
    init(models: any ScreenModelFactory) {
        self.models = models
        // Tonight tells when the reminder comes.
        _store = StateObject(wrappedValue: ScreenStore(
            models.makeSleep(night: SleepFormat.day(Date()), startOnNight: false)
        ))
    }

    // MARK: - Body
    var body: some View {
        content
            .macPage(title: String(localized: "sleep.title", bundle: .module))
            .macNotice(store.state.failureText) { store.send(.dismissSaveFailure) }
            .observing(store)
            .onAppear { store.send(.followChanges) }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(MacSleepIdentifiers.page)
    }
}

// MARK: - Subviews
private extension SleepPlanPage {

    var state: SleepState { store.state }

    @ViewBuilder var content: some View {
        switch state.phase {
        case .loading: MacStatusView(.loading)
        case .failure(let failure): MacStatusView(.failure(failure) { store.send(.retry) })
        case .ready:
            MacReadingPage {
                VStack(alignment: .leading, spacing: 32) {
                    VStack(alignment: .leading, spacing: 18) {
                        Text("sleep.title", bundle: .module).font(MacTypography.pageTitle)
                        planSwitch
                    }
                    if state.enabled { SleepNights(models: models) }
                    SleepSchedules(store: store)
                    preparation
                    SleepAlarmSettings(store: store, models: models)
                    SleepTriggers(store: store)
                }
            }
        }
    }

    var planSwitch: some View {
        SleepGroup {
            SleepRow(
                symbol: "moon.stars.fill",
                tint: Theme.Colors.sleep,
                title: Text("sleep.plan.title", bundle: .module),
                subtitle: Text(state.enabled ? "sleep.plan.on" : "sleep.plan.off", bundle: .module)
            ) {
                Toggle(isOn: switched(.enabled, state.enabled)) { Text("sleep.plan.title", bundle: .module) }
                    .accessibilityIdentifier(MacSleepIdentifiers.enabled)
            }
        }
    }

    var preparation: some View {
        SleepGroup("sleep.prep.header", footer: "sleep.goal.hint") {
            SleepRow(symbol: "target", tint: .green, title: Text("sleep.schedule.goal", bundle: .module)) {
                minutesPicker(
                    "sleep.schedule.goal", .goal, state.goalMinutes, options: state.goalOptions, SleepFormat.duration
                )
                .accessibilityIdentifier(MacSleepIdentifiers.goal)
            }
            SleepRow(
                symbol: "bell.fill",
                tint: Theme.Colors.sleep,
                title: Text("sleep.prep.remind", bundle: .module),
                subtitle: reminderTime
            ) {
                HStack(spacing: 10) {
                    if state.prepReminder {
                        minutesPicker(
                            "sleep.schedule.windDown", .reminderLead, state.prepReminderMinutes,
                            options: state.reminderLeadOptions, SleepFormat.lead
                        )
                        .accessibilityIdentifier(MacSleepIdentifiers.reminderLead)
                    }
                    Toggle(isOn: switched(.prepReminder, state.prepReminder)) {
                        Text("sleep.prep.remind", bundle: .module)
                    }
                    .accessibilityIdentifier(MacSleepIdentifiers.prepReminder)
                }
            }
            SleepRow(
                symbol: "bell.slash.fill",
                tint: .pink,
                title: Text("sleep.prep.mute", bundle: .module),
                subtitle: Text("sleep.prep.mute.sub", bundle: .module)
            ) {
                Toggle(isOn: switched(.muteSemp, state.muteSemp)) { Text("sleep.prep.mute", bundle: .module) }
                    .accessibilityIdentifier(MacSleepIdentifiers.muteSemp)
            }
        }
    }

    /// When the reminder comes tonight.
    var reminderTime: Text? {
        guard state.prepReminder, let minutes = state.night?.reminderMinutes else { return nil }
        let format = String(localized: "sleep.prep.at", bundle: .module)
        return Text(verbatim: String(format: format, locale: .current, SleepFormat.time(minutes)))
    }

    func switched(_ target: SleepSwitch, _ isOn: Bool) -> Binding<Bool> {
        SleepBindings.showing(isOn) { store.setting(.setSwitch(target, isOn: $0)) }
    }

    func minutesPicker(
        _ title: LocalizedStringKey,
        _ choice: SleepMinutesChoice,
        _ value: Int,
        options: [Int],
        _ name: @escaping (Int) -> String
    ) -> some View {
        Picker(selection: SleepBindings.showing(value) { store.setting(.pickMinutes(choice, minutes: $0)) }) {
            // A value set elsewhere that is no option still shows.
            ForEach(options.contains(value) ? options : (options + [value]).sorted(), id: \.self) { minutes in
                Text(verbatim: name(minutes)).tag(minutes)
            }
        } label: {
            Text(title, bundle: .module)
        }
        .pickerStyle(.menu)
        .tint(.primary)
        .fixedSize()
    }
}

// MARK: - Preview
#Preview {
    let models = ScriptedScreenModelFactory()
    models.sleep = { _, _ in
        ScriptedSleepScreenModel(state: SleepState(
            phase: .ready,
            shortcutTriggers: [.sleepModeOn(), SleepShortcutTrigger(anchor: .alarm, offsetMinutes: -15, code: "2A")],
            goalOptions: [450, 480], reminderLeadOptions: [30, 60],
            plans: [SleepPlanItem(
                id: "p1", name: "Mon–Fri", wakeDays: [1, 2, 3, 4, 5], bedMinutes: 1_380, wakeMinutes: 405,
                durationMinutes: 465, alarm: true
            )]
        ))
    }
    return SleepPlanPage(models: models).frame(width: 820, height: 900)
}
