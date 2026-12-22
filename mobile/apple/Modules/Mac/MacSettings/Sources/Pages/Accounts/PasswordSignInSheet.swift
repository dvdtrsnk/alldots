import CoreKit
import MacKit
import SwiftUI

// MARK: - Presentation
extension View {

    /// Shows the sheet that signs a password account in again while `signIn` is open.
    func passwordSignIn(
        _ signIn: InternetPasswordSignIn?,
        send: @escaping (InternetPasswordSignInStep) -> Void
    ) -> some View {
        sheet(isPresented: Binding(get: { signIn != nil }, set: { if !$0 { send(.cancel) } })) {
            if let signIn { PasswordSignInSheet(signIn: signIn, send: send) }
        }
    }
}

// MARK: - Failure
extension InternetConnectFailure {

    /// Whether another password may help, so the person goes on in its field.
    var isAboutThePassword: Bool { self == .wrongCredentials || self == .appPasswordRequired }
}

/// Signs an iCloud or another password account in again: its password (an app-specific one for iCloud) and, when it
/// changed, its user name. The server checks the login before it keeps it, so the sheet stays with the reason when it
/// is refused and closes when it is accepted.
private struct PasswordSignInSheet: View {

    // MARK: - Dependencies
    let signIn: InternetPasswordSignIn
    let send: (InternetPasswordSignInStep) -> Void
    @State private var password = ""
    @State private var username = ""
    @FocusState private var isPasswordFocused: Bool

    // MARK: - Body
    var body: some View {
        SettingsSheet(
            title: Text("internetAccount.signInAgain", bundle: .module), failure: signIn.failure?.message,
            isWorking: signIn.submitting
        ) {
            Section {
                SecureField(text: $password) { Text(verbatim: passwordLabel) }
                    .focused($isPasswordFocused)
                    .macInitialFocus($isPasswordFocused)
                    .accessibilityIdentifier(MacSettingsIdentifiers.passwordSheetPassword)
                TextField(text: $username, prompt: signIn.address.map { Text(verbatim: $0) }) {
                    Text("internetAccount.passwordSignIn.username", bundle: .module)
                }
                .accessibilityIdentifier(MacSettingsIdentifiers.passwordSheetUsername)
            } header: {
                if let address = signIn.address { Text(verbatim: address) }
            } footer: {
                if signIn.icloud {
                    SettingsFooter("internetAccount.passwordSignIn.hint", "internetAccounts.add.icloudHint")
                } else {
                    SettingsFooter("internetAccount.passwordSignIn.hint")
                }
            }
        } buttons: {
            Button { send(.cancel) } label: { Text("internetAccounts.add.cancel", bundle: .module) }
                .keyboardShortcut(.cancelAction)
                .accessibilityIdentifier(MacSettingsIdentifiers.passwordSheetCancel)
            Button(action: submit) { Text("internetAccounts.add.signIn.submit", bundle: .module) }
                .keyboardShortcut(.defaultAction)
                .accessibilityIdentifier(MacSettingsIdentifiers.passwordSheetSubmit)
        }
        .onSubmit(submit)
        .disabled(signIn.submitting)
        .onChange(of: signIn.submitting) { _, isSubmitting in
            guard !isSubmitting, signIn.failure?.isAboutThePassword == true else { return }
            // The fields take the keyboard again only once they are enabled.
            Task { isPasswordFocused = true }
        }
        .interactiveDismissDisabled(signIn.submitting)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacSettingsIdentifiers.passwordSheet)
    }

    // MARK: - Private
    private var passwordLabel: String {
        signIn.icloud ? String(localized: "internetAccounts.add.appPassword", bundle: .module)
            : String(localized: "internetAccounts.add.password", bundle: .module)
    }

    private func submit() { send(.submit(password: password, username: username)) }
}

// MARK: - Preview
#Preview {
    PasswordSignInSheet(
        signIn: InternetPasswordSignIn(
            accountId: "a1", address: "adam@icloud.com", icloud: true, failure: .appPasswordRequired
        ),
        send: { _ in }
    )
}
