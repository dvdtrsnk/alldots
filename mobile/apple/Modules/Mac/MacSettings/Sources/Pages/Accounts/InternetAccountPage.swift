import AuthenticationServices
import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// One internet account: a switch per service with what it is doing, a calendar sync on request, its name and the
/// number of connections its server may open, what Semp may do with its mail, and its removal, which says what it would
/// hide before it asks. Switching a service off asks first, because it removes what the service synced.
struct InternetAccountPage: View {

    // MARK: - Dependencies
    @StateObject private var store: ScreenStore<
        InternetAccountState, InternetAccountAction, InternetAccountEffect
    >
    @StateObject private var signIn = ShownSignIn()
    private let open: (MacSettingsPage) -> Void
    @Environment(\.webAuthenticationSession)
    private var webAuthenticationSession
    @Environment(\.authorizationController)
    private var authorizationController
    @Environment(\.requestNotificationPermission)
    private var requestPermission

    // MARK: - Init
    init(accountId: String, models: any ScreenModelFactory, open: @escaping (MacSettingsPage) -> Void) {
        _store = StateObject(wrappedValue: ScreenStore(models.makeInternetAccount(accountId: accountId)))
        self.open = open
    }

    // MARK: - Body
    var body: some View {
        content
            .observing(store) { effect in
                switch effect {
                case .removed: open(.internetAccounts)
                case .calendarsTurnedOn: Task { await requestPermission() }
                case .openSignIn(let url): showBrowser(url)
                }
            }
            .confirmationDialog(
                Text(verbatim: offTitle), isPresented: confirmsOff, titleVisibility: .visible
            ) {
                Button(role: .destructive) { store.send(.confirmServiceOff, keepingWhile: \.saving) } label: {
                    Text("internetAccount.off.confirm", bundle: .module)
                }
                .accessibilityIdentifier(MacSettingsIdentifiers.accountConfirmOff)
                Button(role: .cancel) {} label: { Text("internetAccount.off.cancel", bundle: .module) }
            } message: {
                Text(verbatim: offMessage)
            }
            .confirmationDialog(
                Text("internetAccount.remove.title", bundle: .module), isPresented: confirmsRemoval,
                titleVisibility: .visible
            ) {
                Button(role: .destructive) {
                    store.send(.confirmRemoval, keepingWhile: { $0.removal == .removing })
                } label: {
                    Text("internetAccount.remove.confirm", bundle: .module)
                }
                .accessibilityIdentifier(MacSettingsIdentifiers.accountConfirmRemove)
                Button(role: .cancel) {} label: { Text("internetAccount.remove.cancel", bundle: .module) }
            } message: {
                Text(verbatim: impact)
            }
            .passwordSignIn(state.passwordSignIn) { store.send(.passwordSignIn($0)) }
            .settingsFailure("profile.failed.title", message: failure) { store.send(.dismissFailure) }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(MacSettingsIdentifiers.account)
    }
}

// MARK: - Subviews
private extension InternetAccountPage {

    var state: InternetAccountState { store.state }

    @ViewBuilder var content: some View {
        switch (state.phase, state.account) {
        case (.failure(let failure), _): MacStatusView(.failure(failure) { store.send(.retry) })
        case (.content, let account?): details(account)
        case (.loading, _), (.content, nil): MacStatusView(.loading)
        }
    }

    func details(_ account: InternetAccountDetail) -> some View {
        SettingsForm {
            identity(account)
            if account.mail == .needsReauthorization || account.canSignInAgain { reauthorization(account) }
            services(account)
            if account.mailEnabled {
                mail(account)
                semp(account)
            }
            Section {
                HStack {
                    Spacer()
                    if state.removal == .loadingImpact || state.removal == .removing {
                        ProgressView().controlSize(.small)
                    }
                    Button(role: .destructive) { store.send(.requestRemoval) } label: {
                        Text("internetAccount.removeEllipsis", bundle: .module)
                    }
                    .disabled(state.removal != .idle)
                    .accessibilityIdentifier(MacSettingsIdentifiers.accountRemove)
                }
            }
        }
    }

    func identity(_ account: InternetAccountDetail) -> some View {
        Section {
            HStack(spacing: 14) {
                InternetAccountProviderBadge(provider: account.provider, size: 44)
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: account.name).font(MacTypography.sectionTitle)
                    if let address = account.address {
                        Text(verbatim: address).foregroundStyle(.secondary).textSelection(.enabled)
                    }
                }
            }
            .padding(.vertical, 4)
            CommittedTextField("internetAccount.name", stored: account.name) {
                store.send(.rename($0), keepingWhile: \.saving)
            }
                .accessibilityIdentifier(MacSettingsIdentifiers.accountName)
        }
    }

    func reauthorization(_ account: InternetAccountDetail) -> some View {
        Section {
            HStack {
                SettingsNotice(
                    title: Text("internetAccount.reauth.title", bundle: .module),
                    detail: Text(verbatim: reauthorizationText(account))
                )
                Spacer(minLength: 12)
                if account.canSignInAgain {
                    Button { store.send(.signIn(.again)) } label: {
                        Text("internetAccount.signInAgain", bundle: .module)
                    }
                    .disabled(state.signingIn)
                    .accessibilityIdentifier(MacSettingsIdentifiers.accountSignInAgain)
                }
            }
        }
    }

    func services(_ account: InternetAccountDetail) -> some View {
        Section {
            service(.mail, isOn: account.mailEnabled, status: account.mail)
                .accessibilityIdentifier(MacSettingsIdentifiers.accountMail)
            service(.calendars, isOn: account.calendarsEnabled, status: account.calendars)
                .accessibilityIdentifier(MacSettingsIdentifiers.accountCalendars)
            calendarNotice(account)
            if account.calendarsEnabled {
                LabeledContent {
                    Button { store.send(.syncNow, keepingWhile: \.syncRequested) } label: {
                        Text("internetAccount.syncNow.short", bundle: .module)
                    }
                        .disabled(state.syncRequested)
                        .accessibilityIdentifier(MacSettingsIdentifiers.accountSyncNow)
                } label: {
                    Text("internetAccount.syncNow", bundle: .module)
                }
            }
        } header: {
            Text("internetAccount.services", bundle: .module)
        } footer: {
            SettingsFooter("internetAccount.services.footer")
        }
    }

    /// The shared model decides whether the change is written at once or asked first, so the switch only reports it.
    func service(_ service: InternetAccountService, isOn: Bool, status: InternetServiceStatus) -> some View {
        Toggle(isOn: Binding(
            get: { isOn }, set: { store.send(.setService(service, enabled: $0), keepingWhile: \.saving) }
        )) {
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: service.name)
                InternetServiceStatusLabel(status: status)
            }
        }
    }

    @ViewBuilder
    func calendarNotice(_ account: InternetAccountDetail) -> some View {
        if account.calendars == .needsConsent {
            HStack {
                SettingsNotice(title: Text("internetAccount.consent", bundle: .module))
                Spacer(minLength: 12)
                if account.canAllowCalendarAccess {
                    Button { store.send(.signIn(.allowCalendarAccess)) } label: {
                        Text("internetAccount.allowCalendars", bundle: .module)
                    }
                    .disabled(state.signingIn)
                    .accessibilityIdentifier(MacSettingsIdentifiers.accountAllowCalendars)
                }
            }
        } else if account.calendars == .error {
            SettingsNotice(title: Text("internetAccount.calendarError", bundle: .module))
        }
    }

    func mail(_ account: InternetAccountDetail) -> some View {
        Section {
            row("internetAccount.sync", Self.mode(account.syncMode))
            row(
                "internetAccount.last",
                AccountFormat.moment(account.lastSuccessfulSyncAt)
                    ?? String(localized: "internetAccount.never", bundle: .module)
            )
            if let downloaded = account.syncedMessageCount {
                row("internetAccount.downloaded", downloaded.formatted())
            }
            if account.connectionLimitApplies { connections(account) }
        } header: {
            Text("internetAccount.mail", bundle: .module)
        }
    }

    func connections(_ account: InternetAccountDetail) -> some View {
        LabeledContent {
            HStack(spacing: 8) {
                Text(account.connectionLimit, format: .number).monospacedDigit()
                Stepper(
                    value: Binding(
                        get: { account.connectionLimit },
                        set: {
                            let delta = $0 - account.connectionLimit
                            store.send(.stepConnectionLimit(delta: delta), keepingWhile: \.saving)
                        }
                    ),
                    in: account.minConnectionLimit...account.maxConnectionLimit
                ) {
                    Text("internetAccount.connections", bundle: .module)
                }
                .labelsHidden()
                .accessibilityValue(Text(account.connectionLimit, format: .number))
            }
        } label: {
            SettingsLabel("internetAccount.connections", detail: "internetAccount.connections.hint")
        }
        .accessibilityIdentifier(MacSettingsIdentifiers.accountConnections)
    }

    func semp(_ account: InternetAccountDetail) -> some View {
        Section {
            row("internetAccount.draftsRow", String(localized: "internetAccount.always", bundle: .module))
            row(
                "internetAccount.autoSend",
                String(localized: "internetAccount.autoSend.count \(account.autonomousSendProjectCount)",
                       bundle: .module)
            )
        } header: {
            Text("internetAccount.semp", bundle: .module)
        } footer: {
            SettingsFooter("internetAccount.autoSend.footer")
        }
    }

    func row(_ title: LocalizedStringKey, _ value: String) -> some View {
        LabeledContent { Text(verbatim: value) } label: { Text(title, bundle: .module) }
    }
}

// MARK: - Private
private extension InternetAccountPage {

    func showBrowser(_ url: String) {
        let system = SystemSignIn(webAuthenticationSession, authorizationController)
        signIn.show { [store] in
            let outcome = await system.openBrowser(url)
            guard !Task.isCancelled else { return }
            store.send(.signIn(InternetAccountSignIn(outcome)), keepingWhile: \.signingIn)
        }
    }

    var confirmsOff: Binding<Bool> {
        Binding(
            get: { state.confirmingOff != nil },
            set: { if !$0, store.currentState.confirmingOff != nil { store.send(.cancelServiceOff) } }
        )
    }

    var confirmsRemoval: Binding<Bool> {
        Binding(
            get: { state.removal == .confirming },
            set: { if !$0, store.currentState.removal == .confirming { store.send(.cancelRemoval) } }
        )
    }

    var failure: String? {
        if state.actionFailed { return String(localized: "internetAccount.failure", bundle: .module) }
        return state.signInFailure?.message
    }

    var offTitle: String {
        state.confirmingOff == .mail ? String(localized: "internetAccount.off.mail.title", bundle: .module)
            : String(localized: "internetAccount.off.calendars.title", bundle: .module)
    }

    var offMessage: String {
        state.confirmingOff == .mail ? String(localized: "internetAccount.off.mail.message", bundle: .module)
            : String(localized: "internetAccount.off.calendars.message", bundle: .module)
    }

    var impact: String {
        guard let impact = state.impact else { return "" }
        return SettingsWords.text(
            "internetAccount.remove.impact", impact.messages, impact.drafts, impact.threads, impact.attachmentsKept
        )
    }

    static func mode(_ mode: String) -> String {
        switch mode {
        case "gmail_api": String(localized: "internetAccount.mode.gmail", bundle: .module)
        case "graph_api": String(localized: "internetAccount.mode.graph", bundle: .module)
        case "imap": String(localized: "internetAccount.mode.imap", bundle: .module)
        default: mode
        }
    }

    func reauthorizationText(_ account: InternetAccountDetail) -> String {
        if account.canSignInAgain { return String(localized: "internetAccount.reauth.signIn", bundle: .module) }
        guard let since = AccountFormat.moment(account.failingSince) else {
            return String(localized: "internetAccount.reauth.text", bundle: .module)
        }
        return SettingsWords.text("internetAccount.reauth.since", since)
    }
}

// MARK: - Browser
extension InternetAccountSignIn {

    /// The report of how the browser of a sign-in ended.
    init(_ outcome: SystemSignIn.BrowserOutcome) {
        self = switch outcome {
        case .returned(let url): .returned(callbackUrl: url)
        case .cancelled: .cancelled
        case .failed: .failed
        }
    }
}

// MARK: - Preview
#Preview {
    let models = ScriptedScreenModelFactory()
    models.internetAccount = { id in
        ScriptedInternetAccountScreenModel(state: InternetAccountState(
            phase: .content,
            account: InternetAccountDetail(
                id: id, name: "iCloud", address: "adam@icloud.com", provider: "icloud", syncMode: "imap",
                mailEnabled: true, calendarsEnabled: true, mail: .ok, calendars: .pending,
                lastSuccessfulSyncAt: "2026-11-20T08:12:00Z", failingSince: nil, connectionLimit: 3,
                connectionLimitApplies: true, minConnectionLimit: 1, maxConnectionLimit: 15,
                autonomousSendProjectCount: 1
            )
        ))
    }
    return InternetAccountPage(accountId: "a1", models: models) { _ in }.frame(width: 600, height: 640)
}
