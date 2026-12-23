import AppKit
import CoreKit
import MacKit
import SwiftUI

/// Whether macOS lets this Mac notify, what Semp sends to the person and what counts on the icon. A switch shows at
/// once and is taken back when the server refuses it.
struct NotificationsPage: View {

    // MARK: - Dependencies
    @StateObject private var store: ScreenStore<
        NotificationSettingsState, NotificationSettingsAction, NotificationSettingsEffect
    >
    @Environment(\.requestNotificationPermission)
    private var requestPermission
    @Environment(\.openURL)
    private var openURL
    /// Nil until it was read.
    @State private var permission: NotificationPermission?

    // MARK: - Init
    init(models: any ScreenModelFactory) {
        _store = StateObject(wrappedValue: ScreenStore(models.makeNotificationSettings()))
    }

    // MARK: - Body
    var body: some View {
        content
            .observing(store) { effect in
                switch effect {
                case .requestPermission: request()
                }
            }
            .task { permission = await .current() }
            // The person may come back from System Settings.
            .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)) { _ in
                Task { permission = await .current() }
            }
            .settingsFailure("notifications.failed", store.state.writeFailure) { store.send(.dismissFailure) }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(MacSettingsIdentifiers.notifications)
    }

    // MARK: - Private
    private func request() {
        Task {
            await requestPermission()
            permission = await .current()
        }
    }
}

// MARK: - Subviews
private extension NotificationsPage {

    @ViewBuilder var content: some View {
        switch (store.state.phase, store.state.choices) {
        case (.loading, _): MacStatusView(.loading)
        case (.error, _), (.content, nil): MacStatusView(.failure(store.state.failure) { store.send(.retry) })
        case (.content, let choices?): form(choices)
        }
    }

    func form(_ choices: NotificationChoices) -> some View {
        SettingsForm {
            thisMac
            Section {
                toggle(.approvals, "notifications.approvals", "notifications.approvals.hint", choices)
                toggle(.invites, "notifications.invites", "notifications.invites.hint", choices)
                toggle(.reminders, "notifications.reminders", "notifications.reminders.hint", choices)
                toggle(.calendarChanges, "notifications.calendarChanges", "notifications.calendarChanges.hint", choices)
                Picker(selection: level(choices)) {
                    ForEach(AccountProblemsLevel.allCases, id: \.self) { Text(verbatim: $0.name).tag($0) }
                } label: {
                    SettingsLabel(
                        Text("notifications.problems", bundle: .module),
                        detail: Text(verbatim: choices.problemsLevel.hint)
                    )
                }
                .accessibilityIdentifier(MacSettingsIdentifiers.notificationProblems)
                if choices.problemsLevel != .off {
                    toggle(.problemsSummary, "notifications.summary", "notifications.summary.hint", choices)
                }
            } header: {
                Text("notifications.section.send", bundle: .module)
            } footer: {
                SettingsFooter("notifications.hint")
            }
            Section {
                toggle(.badgeApprovals, "notifications.badge.approvals", nil, choices)
                toggle(.badgeInvites, "notifications.badge.invites", nil, choices)
                toggle(.badgeInbox, "notifications.badge.inbox", nil, choices)
            } header: {
                Text("notifications.section.badge", bundle: .module)
            } footer: {
                SettingsFooter("notifications.badge.hint")
            }
        }
    }

    var thisMac: some View {
        Section {
            HStack(spacing: 10) {
                Image(systemName: permission == .denied ? "bell.slash.fill" : "bell.badge.fill")
                    .foregroundStyle(permission == .denied ? .orange : .secondary)
                    .frame(width: 20)
                    .accessibilityHidden(true)
                SettingsLabel(permissionTitle, detail: "notifications.mac.detail")
                Spacer(minLength: 12)
                switch permission {
                case .undecided:
                    Button { request() } label: { Text("notifications.mac.allow", bundle: .module) }
                        .accessibilityIdentifier(MacSettingsIdentifiers.notificationPermission)
                case .denied, .allowed:
                    Button { NotificationPermission.systemSettings.map { openURL($0) } } label: {
                        Text("notifications.mac.open", bundle: .module)
                    }
                    .accessibilityIdentifier(MacSettingsIdentifiers.notificationPermission)
                case nil: EmptyView()
                }
            }
        }
    }

    var permissionTitle: LocalizedStringKey {
        switch permission {
        case .undecided, nil: "notifications.mac.undecided"
        case .denied: "notifications.mac.denied"
        case .allowed: "notifications.mac.allowed"
        }
    }

    func toggle(
        _ choice: AccountNotificationSwitch,
        _ title: LocalizedStringKey,
        _ hint: LocalizedStringKey?,
        _ choices: NotificationChoices
    ) -> some View {
        Toggle(isOn: Binding(
            get: { choices.isOn(choice) }, set: { store.send(.set(choice, enabled: $0), keepingWhile: \.saving) }
        )) {
            SettingsLabel(title, detail: hint)
        }
        .accessibilityIdentifier(MacSettingsIdentifiers.notificationSwitchPrefix + choice.identifier)
    }

    func level(_ choices: NotificationChoices) -> Binding<AccountProblemsLevel> {
        Binding(get: { choices.problemsLevel }, set: { store.send(.setProblemsLevel($0), keepingWhile: \.saving) })
    }
}

// MARK: - Words
private extension AccountProblemsLevel {

    var name: String {
        switch self {
        case .off: String(localized: "notifications.level.off", bundle: .module)
        case .critical: String(localized: "notifications.level.critical", bundle: .module)
        case .all: String(localized: "notifications.level.all", bundle: .module)
        }
    }

    var hint: String {
        switch self {
        case .off: String(localized: "notifications.level.off.hint", bundle: .module)
        case .critical: String(localized: "notifications.level.critical.hint", bundle: .module)
        case .all: String(localized: "notifications.level.all.hint", bundle: .module)
        }
    }
}

// MARK: - Identifiers
private extension AccountNotificationSwitch {

    var identifier: String {
        switch self {
        case .approvals: "approvals"
        case .invites: "invites"
        case .reminders: "reminders"
        case .calendarChanges: "calendarChanges"
        case .problemsSummary: "problemsSummary"
        case .badgeApprovals: "badgeApprovals"
        case .badgeInvites: "badgeInvites"
        case .badgeInbox: "badgeInbox"
        }
    }
}

// MARK: - Preview
#Preview {
    let models = ScriptedScreenModelFactory()
    models.notificationSettings = {
        ScriptedNotificationSettingsScreenModel(
            state: NotificationSettingsState(phase: .content, choices: NotificationChoices())
        )
    }
    return NotificationsPage(models: models).frame(width: 600, height: 700)
}
