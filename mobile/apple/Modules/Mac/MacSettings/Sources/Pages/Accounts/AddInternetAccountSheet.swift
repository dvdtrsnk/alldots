import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// The sheet that adds an internet account. It asks for the provider first: iCloud and Other go on to a form with an
/// address and a password (iCloud with an app-specific one, Other with its servers), Google and Microsoft to the choice
/// whether Calendars syncs too, and then sign in in a browser. The server checks the login before it saves anything.
/// The text typed here stays in this view and goes to the shared model when the form is submitted.
struct AddInternetAccountSheet: View {

    // MARK: - Provider
    enum Provider: String, CaseIterable, Identifiable {

        case icloud, google, microsoft, other

        var id: Self { self }
    }

    // MARK: - Dependencies
    @ObservedObject var store: InternetAccountsStore
    @State private var provider: Provider?
    @Environment(\.dismiss)
    private var dismiss

    // MARK: - Body
    var body: some View {
        Group {
            switch provider {
            case nil: choice
            case .icloud: InternetPasswordForm(provider: .icloud, store: store) { back() }
            case .other: InternetPasswordForm(provider: .other, store: store) { back() }
            case .google: InternetBrowserForm(provider: .google, store: store) { back() }
            case .microsoft: InternetBrowserForm(provider: .microsoft, store: store) { back() }
            }
        }
        .interactiveDismissDisabled(store.state.connecting)
        .onDisappear { store.send(.dismissConnectFailure) }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacSettingsIdentifiers.addSheet)
    }

    // MARK: - Subviews
    private var choice: some View {
        SettingsSheet(title: Text("internetAccounts.add.title", bundle: .module)) {
            Section {
                ForEach(Provider.allCases) { provider in
                    Button { self.provider = provider } label: {
                        HStack(spacing: 12) {
                            InternetAccountProviderBadge(provider: provider.key, size: 28)
                            SettingsLabel(
                                Text(verbatim: provider.name),
                                detail: provider == .other
                                    ? Text("internetAccounts.add.provider.otherHint", bundle: .module) : nil
                            )
                            Spacer()
                            Image(systemName: "chevron.right").font(.system(size: 11, weight: .semibold))
                                .foregroundStyle(.tertiary)
                        }
                        .contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier(MacSettingsIdentifiers.addProviderPrefix + provider.rawValue)
                }
            }
        } buttons: {
            Button { dismiss() } label: { Text("internetAccounts.add.cancel", bundle: .module) }
                .keyboardShortcut(.cancelAction)
                .accessibilityIdentifier(MacSettingsIdentifiers.addCancel)
        }
    }

    private func back() {
        store.send(.dismissConnectFailure)
        provider = nil
    }
}

// MARK: - Copy
extension AddInternetAccountSheet.Provider {

    var name: String {
        switch self {
        case .icloud: String(localized: "internetAccounts.add.provider.icloud", bundle: .module)
        case .google: String(localized: "internetAccounts.add.provider.google", bundle: .module)
        case .microsoft: String(localized: "internetAccounts.add.provider.microsoft", bundle: .module)
        case .other: String(localized: "internetAccounts.add.provider.other", bundle: .module)
        }
    }

    /// The key the server stores the provider under.
    var key: String {
        switch self {
        case .icloud: "icloud"
        case .google: "gmail"
        case .microsoft: "outlook"
        case .other: "generic"
        }
    }
}

/// The address, the password and the servers of an account that connects with a password. A connect refused because the
/// address is connected already offers to open that account.
private struct InternetPasswordForm: View {

    // MARK: - Dependencies
    let provider: InternetPasswordProvider
    @ObservedObject var store: InternetAccountsStore
    let back: () -> Void
    @State private var address = ""
    @State private var password = ""
    @State private var imapHost = ""
    @State private var smtpHost = ""
    @State private var caldavUrl = ""
    @FocusState private var isFirstFocused: Bool
    @FocusState private var isPasswordFocused: Bool

    // MARK: - Body
    var body: some View {
        SettingsSheet(
            title: Text(verbatim: title),
            failure: store.state.connectFailure?.message,
            isWorking: store.state.connecting
        ) {
            Section {
                TextField(text: $address, prompt: Text(verbatim: "name@example.com")) {
                    Text("internetAccounts.add.address", bundle: .module)
                }
                .textContentType(.username)
                .focused($isFirstFocused)
                .macInitialFocus($isFirstFocused)
                .accessibilityIdentifier(MacSettingsIdentifiers.addAddress)
                SecureField(text: $password) { Text(verbatim: passwordLabel) }
                    .focused($isPasswordFocused)
                    .accessibilityIdentifier(MacSettingsIdentifiers.addPassword)
                if provider == .other { servers }
            } footer: {
                switch provider {
                case .icloud: SettingsFooter("internetAccounts.add.icloudHint")
                case .other: SettingsFooter("internetAccounts.add.otherHint", "internetAccounts.add.caldavHint")
                }
            }
        } buttons: {
            if store.state.existingAccountId != nil {
                Button { store.send(.openExisting) } label: {
                    Text("internetAccounts.add.openExisting", bundle: .module)
                }
                .accessibilityIdentifier(MacSettingsIdentifiers.addOpenExisting)
            }
            InternetFormButtons(
                submitTitle: Text("internetAccounts.add.submit", bundle: .module),
                isWorking: store.state.connecting, back: back, submit: submit
            )
        }
        .onSubmit(submit)
        .disabled(store.state.connecting)
        .onChange(of: store.state.connecting) { _, isConnecting in
            guard !isConnecting, store.state.connectFailure?.isAboutThePassword == true else { return }
            // The fields take the keyboard again only once they are enabled.
            Task { isPasswordFocused = true }
        }
    }

    // MARK: - Subviews
    @ViewBuilder private var servers: some View {
        TextField(text: $imapHost, prompt: Text(verbatim: "imap.example.com")) {
            Text("internetAccounts.add.imapServer", bundle: .module)
        }
        .accessibilityIdentifier(MacSettingsIdentifiers.addImap)
        TextField(text: $smtpHost, prompt: Text(verbatim: "smtp.example.com")) {
            Text("internetAccounts.add.smtpServer", bundle: .module)
        }
        .accessibilityIdentifier(MacSettingsIdentifiers.addSmtp)
        TextField(text: $caldavUrl, prompt: Text(verbatim: "https://")) {
            Text("internetAccounts.add.caldavServer", bundle: .module)
        }
        .accessibilityIdentifier(MacSettingsIdentifiers.addCaldav)
    }

    private var title: String {
        switch provider {
        case .icloud: AddInternetAccountSheet.Provider.icloud.name
        case .other: String(localized: "internetAccounts.add.otherTitle", bundle: .module)
        }
    }

    private var passwordLabel: String {
        switch provider {
        case .icloud: String(localized: "internetAccounts.add.appPassword", bundle: .module)
        case .other: String(localized: "internetAccounts.add.password", bundle: .module)
        }
    }

    private func submit() {
        store.send(.connect(
            provider: provider, address: address, password: password, imapHost: imapHost, smtpHost: smtpHost,
            caldavUrl: caldavUrl
        ))
    }
}

/// What a Google or Microsoft account syncs, before its page opens in the browser. Mail always does, because the
/// account is connected through its mail.
private struct InternetBrowserForm: View {

    // MARK: - Dependencies
    let provider: InternetOAuthProvider
    @ObservedObject var store: InternetAccountsStore
    let back: () -> Void
    @State private var calendars = true

    // MARK: - Body
    var body: some View {
        SettingsSheet(
            title: Text(verbatim: title),
            failure: store.state.connectFailure?.message,
            isWorking: store.state.connecting
        ) {
            Section {
                Toggle(isOn: .constant(true)) { Text(verbatim: InternetAccountService.mail.name) }.disabled(true)
                Toggle(isOn: $calendars) { Text(verbatim: InternetAccountService.calendars.name) }
                    .accessibilityIdentifier(MacSettingsIdentifiers.addCalendars)
            } footer: {
                SettingsFooter("internetAccounts.add.signIn.hint")
            }
        } buttons: {
            InternetFormButtons(
                submitTitle: Text("internetAccounts.add.signIn.submit", bundle: .module),
                isWorking: store.state.connecting, back: back
            ) {
                store.send(.startSignIn(provider: provider, calendars: calendars))
            }
        }
        .disabled(store.state.connecting)
    }

    private var title: String {
        switch provider {
        case .google: AddInternetAccountSheet.Provider.google.name
        case .microsoft: AddInternetAccountSheet.Provider.microsoft.name
        }
    }
}

/// Back to the providers, and the button that connects, which Return presses.
private struct InternetFormButtons: View {

    // MARK: - Dependencies
    let submitTitle: Text
    let isWorking: Bool
    let back: () -> Void
    let submit: () -> Void

    // MARK: - Body
    var body: some View {
        Button(action: back) { Text("internetAccounts.add.back", bundle: .module) }
            .keyboardShortcut(.cancelAction)
            .accessibilityIdentifier(MacSettingsIdentifiers.addBack)
        Button(action: submit) { submitTitle }
            .keyboardShortcut(.defaultAction)
            .accessibilityIdentifier(MacSettingsIdentifiers.addSubmit)
    }
}

// MARK: - Preview
#Preview("Providers") {
    AddInternetAccountSheet(
        store: ScreenStore(ScriptedInternetAccountsScreenModel(state: InternetAccountsState(phase: .content)))
    )
}

#Preview("Already connected") {
    InternetPasswordForm(
        provider: .other,
        store: ScreenStore(ScriptedInternetAccountsScreenModel(state: InternetAccountsState(
            phase: .content, connectFailure: .alreadyConnected, existingAccountId: "a1"
        ))),
        back: {}
    )
}
