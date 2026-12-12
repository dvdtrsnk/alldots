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
            emailRow
            Divider().padding(.leading, Theme.Spacing.medium)
            passwordRow
        }
        .background(Theme.Colors.card, in: RoundedRectangle(cornerRadius: Theme.Radius.card, style: .continuous))
    }

    var emailRow: some View {
        HStack(spacing: Theme.Spacing.medium) {
            Text("login.email", bundle: .module).frame(width: 76, alignment: .leading)
            TextField("", text: $email)
                .textInput(.email)
                .focused($focus, equals: .email)
                .submitLabel(.next)
                .onSubmit { focus = .password }
                .onChange(of: email) { viewModel.emailEdited(email) }
                .accessibilityIdentifier(AuthIdentifiers.email)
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
                .onChange(of: password) { viewModel.passwordEdited() }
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
        Button { viewModel.forgotPassword(email: email) } label: {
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
            let providers = ProviderSignIn(webAuthenticationSession, authorizationController)
            viewModel.signIn(with: provider, providers: providers)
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
        viewModel.signIn(email: email, password: password)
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
    LoginScreen(
        viewModel: LoginViewModel(
            model: ScriptedLoginScreenModel(state: .editing(resetRequested: false)),
            router: PreviewAuthRouter()
        )
    )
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
