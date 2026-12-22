import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// How the alarm of the plans rings: its sound, the snooze, and whether only a code stops it. The iPhone rings, which
/// the group says first; what is set here is kept on the server and holds there.
struct SleepAlarmSettings: View {

    // MARK: - Dependencies
    @ObservedObject var store: SleepStore
    @StateObject private var wake: ScreenStore<WakeSettingsState, WakeSettingsAction, Never>

    @Environment(\.macPageIsActive)
    private var isActive

    // MARK: - State
    @State private var typed = ""

    // MARK: - Init
    init(store: SleepStore, models: any ScreenModelFactory) {
        self.store = store
        _wake = StateObject(wrappedValue: ScreenStore(models.makeWakeSettings()))
    }

    // MARK: - Body
    var body: some View {
        SleepGroup("sleep.alarm.header") {
            SleepRow(
                symbol: "iphone",
                tint: .gray,
                title: Text("sleep.phone.title", bundle: .module),
                subtitle: Text("sleep.phone.detail", bundle: .module)
            )
            sound
            snooze
            codes
        }
        .observing(wake)
        .onChange(of: isActive, initial: true) { _, isActive in if isActive { wake.send(.load) } }
    }
}

// MARK: - Subviews
private extension SleepAlarmSettings {

    var sound: some View {
        SleepRow(
            symbol: "speaker.wave.2.fill",
            tint: .orange,
            title: Text("sleep.alarm.sound", bundle: .module),
            subtitle: store.state.alarmSound.detail.map { Text(verbatim: $0) }
        ) {
            Picker(selection: SleepBindings.showing(store.state.alarmSound) { store.setting(.pickSound($0)) }) {
                ForEach(SleepAlarmSound.allCases, id: \.self) { Text(verbatim: $0.name).tag($0) }
            } label: {
                Text("sleep.alarm.sound", bundle: .module)
            }
            .pickerStyle(.menu)
            .tint(.primary)
            .fixedSize()
            .accessibilityIdentifier(MacSleepIdentifiers.sound)
        }
    }

    var snooze: some View {
        SleepRow(
            symbol: "zzz",
            tint: .gray,
            title: Text("sleep.alarm.snooze", bundle: .module),
            subtitle: Text("sleep.alarm.snooze.sub", bundle: .module)
        ) {
            Toggle(isOn: SleepBindings.showing(store.state.alarmSnooze) {
                store.setting(.setSwitch(.alarmSnooze, isOn: $0))
            }) {
                Text("sleep.alarm.snooze", bundle: .module)
            }
            .accessibilityIdentifier(MacSleepIdentifiers.snooze)
        }
    }

    var codes: some View {
        VStack(alignment: .leading, spacing: 0) {
            SleepRow(
                symbol: "qrcode.viewfinder",
                tint: .indigo,
                title: Text("sleep.wake.requiresCode", bundle: .module),
                subtitle: Text(modeKey, bundle: .module)
            ) {
                Toggle(isOn: SleepBindings.showing(wake.state.requiresCode) { write(.setRequiresCode($0)) }) {
                    Text("sleep.wake.requiresCode", bundle: .module)
                }
                .disabled(!wake.state.isLoaded)
                .accessibilityIdentifier(MacSleepIdentifiers.wakeRequiresCode)
            }
            if wake.state.isLoaded, wake.state.requiresCode { codeList }
            if let failure = wake.state.failure {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text(failure.key, bundle: .module)
                        .font(MacTypography.caption)
                        .foregroundStyle(Theme.Colors.destructive)
                    let isUnread = failure == .readFailed
                    Button { wake.send(isUnread ? .load : .dismissFailure) } label: {
                        Text(isUnread ? "sleep.wake.reload" : "sleep.wake.failure.dismiss", bundle: .module)
                    }
                    .buttonStyle(.macQuiet)
                }
                .padding(.leading, 46)
                .padding(.trailing, 12)
                .padding(.bottom, 10)
            }
        }
    }

    var modeKey: LocalizedStringKey {
        switch wake.state.mode {
        case .off: "sleep.wake.footer.off"
        case .needsCode: "sleep.wake.footer.needsCode"
        case .active: "sleep.wake.footer.on"
        }
    }

    var codeList: some View {
        VStack(alignment: .leading, spacing: 2) {
            ForEach(wake.state.codes, id: \.self) { code in
                SleepCodeRow(code: code) { write(.removeCode(code)) }
            }
            HStack(spacing: 6) {
                TextField(text: $typed, prompt: Text("sleep.wake.code.placeholder", bundle: .module)) {
                    Text("sleep.wake.code.type", bundle: .module)
                }
                .textFieldStyle(.roundedBorder)
                .autocorrectionDisabled()
                .frame(maxWidth: 260)
                .onSubmit(add)
                .accessibilityIdentifier(MacSleepIdentifiers.wakeCodeField)
                Button(action: add) { Text("sleep.wake.code.add", bundle: .module) }
                    .disabled(typed.isEmpty)
                    .accessibilityIdentifier(MacSleepIdentifiers.wakeCodeAdd)
            }
            .padding(.top, 4)
            Text("sleep.phone.codes", bundle: .module)
                .font(MacTypography.caption)
                .foregroundStyle(.secondary)
                .padding(.top, 4)
        }
        .padding(.leading, 46)
        .padding(.trailing, 12)
        .padding(.bottom, 12)
    }

    func add() {
        write(.addCode(typed))
        typed = ""
    }

    /// The state does not tell when a change is written, so the page is outlived for as long as a write may take.
    func write(_ action: WakeSettingsAction) {
        let end = ContinuousClock.now + .seconds(15)
        wake.send(action) { _ in ContinuousClock.now < end }
    }
}

/// One code that stops the alarm, with the button that removes it.
private struct SleepCodeRow: View {

    let code: String
    let remove: () -> Void

    var body: some View {
        HStack(spacing: 4) {
            Text(verbatim: code)
                .font(.system(size: 12.5, design: .monospaced))
                .lineLimit(1)
                .truncationMode(.middle)
                .textSelection(.enabled)
                .help(code)
            Button(action: remove) { Image(systemName: "xmark") }
                .buttonStyle(.macIcon)
                .macHelp(Text("sleep.wake.code.remove", bundle: .module))
                .accessibilityIdentifier(MacSleepIdentifiers.wakeCodePrefix + code)
        }
    }
}

// MARK: - Failure
private extension WakeSettingsFailure {

    var key: LocalizedStringKey {
        switch self {
        case .emptyCode: "sleep.wake.failure.emptyCode"
        case .notAuthorized: "sleep.wake.failure.notAuthorized"
        case .limitReached: "sleep.wake.failure.limitReached"
        case .readFailed: "sleep.wake.failure.readFailed"
        case .saveFailed: "sleep.wake.failure.saveFailed"
        case .deviceFailed: "sleep.wake.failure.deviceFailed"
        }
    }
}
