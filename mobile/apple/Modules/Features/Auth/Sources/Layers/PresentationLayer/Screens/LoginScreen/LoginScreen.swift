import CoreKit
import DesignSystem
import SwiftUI

/// The sign-in form: e-mail and password, or Apple, Google or Microsoft, at the deployment the shared layer holds. The
/// typed text stays in this view; the shared ViewModel gets the password only when the person signs in, and the
/// e-mail also on every change, which its hidden debug menu counts on.
struct LoginScreen: View {

    // MARK: - Dependencies
    @StateObject private var viewModel: LoginViewModel
    @Environment(\.webAuthenticationSession)
    private var webAuthenticationSession
    @Environment(\.authorizationController)
    private var authorizationController

    // MARK: - State
    @State private var email = ""
    @State private var password = ""
    @FocusState private var focus: Field?

    fileprivate enum Field { case email, password }

    // MARK: - Init
    init(viewModel: @autoclosure @escaping () -> LoginViewModel) {
        _viewModel = StateObject(wrappedValue: viewModel())
    }

    // MARK: - Body
    var body: some View {
        GeometryReader { proxy in
            ScrollView {
                content
                    .frame(minHeight: min(proxy.size.height, Self.tallestContent))
                    .frame(maxWidth: Theme.Layout.formWidth)
                    .frame(maxWidth: .infinity, minHeight: proxy.size.height)
            }
            .scrollDismissesKeyboard(.interactively)
            .scrollBounceBehavior(.basedOnSize)
        }
        .background { LoginBackground() }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(AuthIdentifiers.loginScreen)
        .task { await viewModel.observe() }
    }

    /// The height the logo, the form and the providers spread over at most, so that a large screen keeps them together.
    private static let tallestContent: CGFloat = 800
}

// MARK: - Subviews
private extension LoginScreen {

    var content: some View {
        VStack(spacing: 0) {
            Spacer(minLength: Theme.Spacing.large)
            header
            Spacer(minLength: Theme.Spacing.large)
            VStack(spacing: Theme.Spacing.medium) {
                form
                notice
                signInButton
                forgotButton
            }
            Spacer(minLength: Theme.Spacing.large)
            providers
        }
        .padding(.horizontal, Theme.Spacing.large)
        .padding(.bottom, Theme.Spacing.medium)
    }

    var header: some View {
        VStack(spacing: Theme.Spacing.medium) {
            Image(decorative: "LoginMark", bundle: .module)
            Text(verbatim: "Alldots")
                .font(.largeTitle.weight(.semibold))
                .accessibilityAddTraits(.isHeader)
        }
    }

    var form: some View {
        VStack(spacing: 0) {
            emailRow
            Divider().padding(.leading, Theme.Spacing.large)
            passwordRow
        }
        .background(Self.surface, in: RoundedRectangle(cornerRadius: Theme.Radius.card, style: .continuous))
    }

    var emailRow: some View {
        TextField(text: $email, prompt: prompt("login.email")) { Text("login.email", bundle: .module) }
            .textFieldStyle(.plain)
            .textInput(.email)
            .textContentType(.username)
            .focused($focus, equals: .email)
            .submitLabel(.next)
            .onSubmit { focus = .password }
            .onChange(of: email) { viewModel.emailEdited(email) }
            .accessibilityIdentifier(AuthIdentifiers.email)
            .padding(.horizontal, Theme.Spacing.large)
            .frame(minHeight: Theme.Layout.buttonHeight)
    }

    var passwordRow: some View {
        SecureField(text: $password, prompt: prompt("login.password")) { Text("login.password", bundle: .module) }
            .textFieldStyle(.plain)
            .textContentType(.password)
            .focused($focus, equals: .password)
            .submitLabel(.go)
            .onSubmit(signIn)
            .onChange(of: password) { viewModel.passwordEdited() }
            .accessibilityIdentifier(AuthIdentifiers.password)
            .padding(.horizontal, Theme.Spacing.large)
            .frame(minHeight: Theme.Layout.buttonHeight)
    }

    /// The name of an empty field, its only label on the screen, so it is darker than the system's placeholder.
    func prompt(_ key: LocalizedStringKey) -> Text {
        Text(key, bundle: .module).foregroundStyle(Theme.Colors.secondaryText)
    }

    @ViewBuilder var notice: some View {
        if let message = viewModel.state.message {
            Text(message)
                .font(.subheadline)
                .foregroundStyle(viewModel.state.isFailure ? Theme.Colors.destructive : Theme.Colors.secondaryText)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, Theme.Spacing.large)
                .accessibilityIdentifier(AuthIdentifiers.message)
        }
    }

    var signInButton: some View {
        Button(action: signIn) {
            Text(viewModel.state.isSigningIn ? "login.signingIn" : "login.signIn", bundle: .module)
                .font(.headline)
                .foregroundStyle(.white)
                .frame(maxWidth: .infinity, minHeight: Theme.Layout.buttonHeight)
                .background(Theme.Colors.appAccent, in: Capsule())
                .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .opacity(viewModel.state.isSigningIn ? Theme.Opacity.dimmed : 1)
        .disabled(viewModel.state.isSigningIn)
        .accessibilityIdentifier(AuthIdentifiers.signIn)
    }

    var forgotButton: some View {
        Button { viewModel.forgotPassword(email: email) } label: {
            Text("login.forgot", bundle: .module)
                .font(.subheadline)
                .foregroundStyle(Theme.Colors.secondaryText)
                .padding(Theme.Spacing.small)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(viewModel.state.isSigningIn)
        .accessibilityIdentifier(AuthIdentifiers.forgot)
    }

    var providers: some View {
        HStack(spacing: Theme.Spacing.large) {
            // A macOS Debug build is signed without the Sign in with Apple entitlement, so its Apple sheet fails and
            // the screen shows a failed sign-in; every other build can show it.
            ForEach(LoginProvider.allCases, id: \.self) { provider in
                providerButton(provider)
            }
        }
    }

    func providerButton(_ provider: LoginProvider) -> some View {
        Button {
            let providers = ProviderSignIn(webAuthenticationSession, authorizationController)
            viewModel.signIn(with: provider, providers: providers)
        } label: {
            ProviderFace(provider: provider)
        }
        .buttonStyle(.plain)
        .disabled(viewModel.state.isSigningIn)
        .accessibilityLabel(Text(verbatim: String(
            format: String(localized: "login.provider.continue", bundle: .module),
            locale: .current,
            provider.name
        )))
        .accessibilityIdentifier(provider.identifier)
    }

    /// The fill of the fields, which lets a little of the page through.
    static let surface = Color(light: 0xFFFFFF, dark: 0x262A30).opacity(0.8)

    func signIn() {
        viewModel.signIn(email: email, password: password)
    }
}

// MARK: - Preview
#Preview("Login") {
    LoginScreen(
        viewModel: LoginViewModel(
            model: ScriptedLoginScreenModel(state: .editing(resetRequested: false)),
            router: PreviewAuthRouter()
        )
    )
}

#Preview("Login, dark") {
    LoginScreen(
        viewModel: LoginViewModel(
            model: ScriptedLoginScreenModel(state: .editing(resetRequested: false)),
            router: PreviewAuthRouter()
        )
    )
    .environment(\.colorScheme, .dark)
}

#Preview("Failed") {
    LoginScreen(
        viewModel: LoginViewModel(
            model: ScriptedLoginScreenModel(state: .failed(.unauthorized)),
            router: PreviewAuthRouter()
        )
    )
}

#Preview("Signing in with Google") {
    LoginScreen(
        viewModel: LoginViewModel(
            model: ScriptedLoginScreenModel(state: .signingIn(provider: .google)),
            router: PreviewAuthRouter()
        )
    )
}

#Preview("Not linked") {
    LoginScreen(
        viewModel: LoginViewModel(
            model: ScriptedLoginScreenModel(state: .providerFailed(.apple, .notLinked)),
            router: PreviewAuthRouter()
        )
    )
}
