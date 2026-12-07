import CoreKit
import DesignSystem
import SwiftUI

/// The sign-in form: server, e-mail and password, or Apple, Google or Microsoft at the same server. The typed text
/// stays in this view; the shared ViewModel gets it only when the person signs in or asks for a password reset.
struct LoginScreen: View {

    // MARK: - Dependencies
    @StateObject private var viewModel: LoginViewModel
    @Environment(\.webAuthenticationSession)
    private var webAuthenticationSession
    @Environment(\.authorizationController)
    private var authorizationController

    // MARK: - State
    @AppStorage("cz.alldots.lastServer")
    private var server = ""
    @State private var email = ""
    @State private var password = ""
    @FocusState private var focus: Field?

    fileprivate enum Field { case server, email, password }

    // MARK: - Init
    init(viewModel: @autoclosure @escaping () -> LoginViewModel) {
        _viewModel = StateObject(wrappedValue: viewModel())
    }

    // MARK: - Body
    var body: some View {
        ScrollView {
            VStack(spacing: Theme.Spacing.large) {
                header
                form
                notice
                signInButton
                forgotButton
                providers
            }
            .padding(.horizontal, Theme.Spacing.medium)
            .padding(.top, Theme.Spacing.hero)
            .onAppear { if server.isEmpty { server = Self.defaultServer } }
            .frame(maxWidth: Theme.Layout.formWidth)
            .frame(maxWidth: .infinity)
        }
        .scrollDismissesKeyboard(.interactively)
        .background(Theme.Colors.groupedBackground)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(AuthIdentifiers.loginScreen)
        .task { await viewModel.observe() }
    }
}

// MARK: - Subviews
private extension LoginScreen {

    var header: some View {
        VStack(spacing: Theme.Spacing.small) {
            Image(systemName: "bubble.left")
                .font(.system(size: 36, weight: .regular))
                .foregroundStyle(.background)
                .frame(width: 76, height: 76)
                .background(Theme.Colors.brand, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
                .accessibilityHidden(true)
            Text("Alldots").font(.largeTitle.bold())
            Text("login.subtitle", bundle: .module).font(.subheadline).foregroundStyle(Theme.Colors.secondaryText)
        }
    }

    var form: some View {
        VStack(spacing: 0) {
            row("login.server", text: $server, field: .server, kind: .url, id: AuthIdentifiers.server)
            Divider().padding(.leading, Theme.Spacing.medium)
            row("login.email", text: $email, field: .email, kind: .email, id: AuthIdentifiers.email)
            Divider().padding(.leading, Theme.Spacing.medium)
            passwordRow
        }
        .background(Theme.Colors.card, in: RoundedRectangle(cornerRadius: Theme.Radius.card, style: .continuous))
    }

    func row(
        _ title: LocalizedStringKey,
        text: Binding<String>,
        field: Field,
        kind: TextInputKind,
        id: String
    ) -> some View {
        HStack(spacing: Theme.Spacing.medium) {
            Text(title, bundle: .module).frame(width: 76, alignment: .leading)
            TextField("", text: text)
                .textInput(kind)
                .focused($focus, equals: field)
                .submitLabel(.next)
                .onSubmit { focus = field == .server ? .email : .password }
                .onChange(of: text.wrappedValue) { viewModel.edited() }
                .accessibilityIdentifier(id)
        }
        .padding(.horizontal, Theme.Spacing.medium)
        .frame(minHeight: Theme.Layout.rowHeight)
    }

    var passwordRow: some View {
        HStack(spacing: Theme.Spacing.medium) {
            Text("login.password", bundle: .module).frame(width: 76, alignment: .leading)
            SecureField(text: $password) { Text("login.password.placeholder", bundle: .module) }
                .textContentType(.password)
                .focused($focus, equals: .password)
                .submitLabel(.go)
                .onSubmit(signIn)
                .onChange(of: password) { viewModel.edited() }
                .accessibilityIdentifier(AuthIdentifiers.password)
        }
        .padding(.horizontal, Theme.Spacing.medium)
        .frame(minHeight: Theme.Layout.rowHeight)
    }

    @ViewBuilder var notice: some View {
        if let message = viewModel.state.message {
            Text(message)
                .font(.subheadline)
                .foregroundStyle(viewModel.state.isFailure ? Theme.Colors.destructive : Theme.Colors.secondaryText)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, Theme.Spacing.medium)
                .accessibilityIdentifier(AuthIdentifiers.message)
        }
    }

    var signInButton: some View {
        Button(action: signIn) {
            HStack(spacing: Theme.Spacing.small) {
                if viewModel.state.isSigningIn { ProgressView() }
                Text(viewModel.state.isSigningIn ? "login.signingIn" : "login.signIn", bundle: .module)
                    .font(.headline)
            }
            .foregroundStyle(.background)
            .frame(maxWidth: .infinity, minHeight: Theme.Layout.buttonHeight)
        }
        .buttonStyle(.borderedProminent)
        .buttonBorderShape(.capsule)
        .tint(Theme.Colors.brand)
        .disabled(viewModel.state.isSigningIn)
        .accessibilityIdentifier(AuthIdentifiers.signIn)
    }

    var forgotButton: some View {
        Button { viewModel.forgotPassword(server: server, email: email) } label: {
            Text("login.forgot", bundle: .module)
        }
        .disabled(viewModel.state.isSigningIn)
        .accessibilityIdentifier(AuthIdentifiers.forgot)
    }

    var providers: some View {
        VStack(spacing: Theme.Spacing.small) {
            HStack(spacing: Theme.Spacing.small) {
                VStack { Divider() }
                Text("login.provider.or", bundle: .module)
                    .font(.footnote)
                    .foregroundStyle(Theme.Colors.secondaryText)
                VStack { Divider() }
            }
            .accessibilityHidden(true)
            // A macOS Debug build is signed without the Sign in with Apple entitlement, so its Apple sheet fails and
            // the screen shows a failed sign-in; every other build can show it.
            ForEach(LoginProvider.allCases, id: \.self) { provider in
                providerButton(provider)
            }
        }
    }

    func providerButton(_ provider: LoginProvider) -> some View {
        Button {
            viewModel.signIn(
                server: server,
                with: provider,
                providers: ProviderSignIn(webAuthenticationSession, authorizationController)
            )
        } label: {
            HStack(spacing: Theme.Spacing.small) {
                if viewModel.state.signingInProvider == provider {
                    ProgressView()
                } else {
                    ProviderMark(provider: provider)
                }
                Text(String(
                    format: String(localized: "login.provider.continue", bundle: .module),
                    locale: .current,
                    provider.name
                ))
                    .font(.headline)
            }
            .foregroundStyle(Theme.Colors.brand)
            .frame(maxWidth: .infinity, minHeight: Theme.Layout.buttonHeight)
            .background(Theme.Colors.card, in: Capsule())
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .disabled(viewModel.state.isSigningIn)
        .accessibilityIdentifier(provider.identifier)
    }

    func signIn() {
        viewModel.signIn(server: server, email: email, password: password)
    }
}

/// The provider's mark beside its name: Apple's logo, Google's "G", Microsoft's four squares, in the text's color.
private struct ProviderMark: View {

    // MARK: - Dependencies
    let provider: LoginProvider

    // MARK: - Body
    var body: some View {
        Group {
            switch provider {
            case .apple: Image(systemName: "apple.logo").font(.title3)
            case .google: Text(verbatim: "G").font(.system(.title3, design: .rounded).weight(.bold))
            case .microsoft:
                Grid(horizontalSpacing: 2, verticalSpacing: 2) {
                    GridRow { square; square }
                    GridRow { square; square }
                }
            }
        }
        .frame(width: 24, height: 24)
        .accessibilityHidden(true)
    }

    private var square: some View {
        Rectangle().frame(width: 8, height: 8)
    }
}

// MARK: - Preview
#Preview("Login") {
    LoginScreen(viewModel: LoginViewModel(model: ScriptedLoginScreenModel(state: .editing(resetRequested: false))))
}

#Preview("Failed") {
    LoginScreen(viewModel: LoginViewModel(model: ScriptedLoginScreenModel(state: .failed(.unauthorized))))
}

#Preview("Signing in with Google") {
    LoginScreen(viewModel: LoginViewModel(model: ScriptedLoginScreenModel(state: .signingIn(provider: .google))))
}

#Preview("Not linked") {
    LoginScreen(
        viewModel: LoginViewModel(model: ScriptedLoginScreenModel(state: .providerFailed(.apple, .notLinked)))
    )
}

// MARK: - Default server
private extension LoginScreen {

    /// The server the app was built for (`AlldotsDefaultServer` in the app's Info.plist), offered while the person
    /// has not signed in to any other one; empty when the build names none.
    static var defaultServer: String {
        Bundle.main.object(forInfoDictionaryKey: "AlldotsDefaultServer") as? String ?? ""
    }
}
