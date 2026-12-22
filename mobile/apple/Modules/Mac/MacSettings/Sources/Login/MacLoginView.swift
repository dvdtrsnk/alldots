import AuthenticationServices
import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// The sign-in form, which fills the window while nobody is signed in: e-mail and password, or Apple, Google or
/// Microsoft in their system sheets. The typed text stays in this view; the shared model gets the password only when
/// the person signs in, and the e-mail on every change, which its hidden debug menu counts on.
public struct MacLoginView: View {

    // MARK: - Dependencies
    private let models: any ScreenModelFactory
    @StateObject private var store: ScreenStore<LoginState, LoginAction, LoginEffect>
    @StateObject private var providerSheet = ShownSignIn()
    @Environment(\.webAuthenticationSession)
    private var webAuthenticationSession
    @Environment(\.authorizationController)
    private var authorizationController

    // MARK: - State
    @State private var email = ""
    @State private var password = ""
    @State private var showsDebugMenu = false
    @FocusState private var isEmailFocused: Bool
    @FocusState private var isPasswordFocused: Bool

    // MARK: - Init
    public init(models: any ScreenModelFactory) {
        self.models = models
        _store = StateObject(wrappedValue: ScreenStore(models.makeLogin()))
    }

    // MARK: - Body
    public var body: some View {
        ScrollView {
            card
                .padding(24)
                .containerRelativeFrame(.vertical, alignment: .center) { height, _ in max(height, 600) }
                .frame(maxWidth: .infinity)
        }
        .scrollBounceBehavior(.basedOnSize)
        .background { MacPaper() }
        .ignoresSafeArea()
        .observing(store) { show($0) }
        .sheet(isPresented: $showsDebugMenu) { ServerEnvironmentSheet(models: models) }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacSettingsIdentifiers.login)
    }

    // MARK: - Private
    private func show(_ effect: LoginEffect) {
        let system = SystemSignIn(webAuthenticationSession, authorizationController)
        switch effect {
        case .openBrowser(let url):
            report { LoginAction(await system.openBrowser(url)) }
        case .askApple(let nonce):
            report { LoginAction(await system.askApple(nonce: nonce)) }
        case .openDebugMenu:
            showsDebugMenu = true
        }
    }

    private func report(_ outcome: @escaping @MainActor () async -> LoginAction) {
        providerSheet.show { [store] in
            let action = await outcome()
            guard !Task.isCancelled else { return }
            store.send(action)
        }
    }

    private func signIn() { store.send(.signIn(email: email, password: password)) }
}

// MARK: - Subviews
private extension MacLoginView {

    var card: some View {
        VStack(spacing: 0) {
            AppIconImage(size: 72)
            Text(verbatim: "Alldots").font(.system(size: 24, weight: .bold)).padding(.top, 8)
            Text("login.subtitle", bundle: .module).foregroundStyle(.secondary).padding(.top, 2)
            fields.padding(.top, 22)
            notice
            signInButton.padding(.top, 14)
            Button { store.send(.forgotPassword(email: email)) } label: { Text("login.forgot", bundle: .module) }
                .buttonStyle(.macQuiet)
                .disabled(store.state.isSigningIn)
                .padding(.top, 8)
                .accessibilityIdentifier(MacSettingsIdentifiers.loginForgot)
            divider.padding(.vertical, 14)
            VStack(spacing: 8) {
                ForEach(LoginProvider.allCases, id: \.self) { provider in
                    LoginProviderButton(provider: provider, isWorking: store.state == .signingIn(provider: provider)) {
                        store.send(.signInWith(provider))
                    }
                }
            }
            .disabled(store.state.isSigningIn)
        }
        .font(MacTypography.body)
        .padding(.horizontal, 36)
        .padding(.vertical, 32)
        .frame(width: 380)
        .background(MacColors.floating, in: .rect(cornerRadius: 18, style: .continuous))
        .overlay { RoundedRectangle(cornerRadius: 18, style: .continuous).strokeBorder(MacColors.separator) }
        .shadow(color: .black.opacity(0.08), radius: 24, y: 8)
    }

    var fields: some View {
        VStack(alignment: .leading, spacing: 10) {
            LoginField(title: "login.email", isFocused: isEmailFocused) {
                TextField(text: $email, prompt: Text(verbatim: "name@example.com")) {
                    Text("login.email", bundle: .module)
                }
                .textContentType(.username)
                .focused($isEmailFocused)
                .macInitialFocus($isEmailFocused)
                .onSubmit { isPasswordFocused = true }
                .onChange(of: email) { store.send(.emailEdited(email)) }
                .accessibilityIdentifier(MacSettingsIdentifiers.loginEmail)
            }
            LoginField(title: "login.password", isFocused: isPasswordFocused) {
                SecureField(text: $password, prompt: Text(verbatim: "")) { Text("login.password", bundle: .module) }
                    .textContentType(.password)
                    .focused($isPasswordFocused)
                    .onSubmit(signIn)
                    .onChange(of: password) { store.send(.edited) }
                    .accessibilityIdentifier(MacSettingsIdentifiers.loginPassword)
            }
        }
    }

    @ViewBuilder var notice: some View {
        if let message = store.state.message {
            Text(verbatim: message)
                .foregroundStyle(store.state.isFailure ? Theme.Colors.destructive : .secondary)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.top, 10)
                .accessibilityIdentifier(MacSettingsIdentifiers.loginMessage)
        }
    }

    var signInButton: some View {
        Button(action: signIn) {
            HStack(spacing: 8) {
                if store.state == .signingIn(provider: nil) {
                    ProgressView().controlSize(.small).environment(\.colorScheme, .dark)
                }
                Text(store.state.isSigningIn ? "login.signingIn" : "login.signIn", bundle: .module)
            }
            .font(.system(size: 14, weight: .semibold))
            .foregroundStyle(.white)
            .frame(maxWidth: .infinity)
            .frame(height: 36)
            .background(Theme.Colors.appAccent, in: .rect(cornerRadius: MacMetrics.Radius.medium))
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .disabled(store.state.isSigningIn)
        .accessibilityIdentifier(MacSettingsIdentifiers.loginSignIn)
    }

    var divider: some View {
        HStack(spacing: 10) {
            MacColors.separator.frame(height: 1)
            Text("login.provider.or", bundle: .module).font(MacTypography.caption).foregroundStyle(.secondary)
            MacColors.separator.frame(height: 1)
        }
        .accessibilityHidden(true)
    }
}

// MARK: - Preview
#Preview {
    let models = ScriptedScreenModelFactory()
    models.login = { ScriptedLoginScreenModel(state: .failed(.unauthorized)) }
    return MacLoginView(models: models).frame(width: 900, height: 640)
}
