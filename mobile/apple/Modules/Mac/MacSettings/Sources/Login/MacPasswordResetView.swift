import CoreKit
import MacKit
import SwiftUI

/// The form of a password-reset link, in a sheet over the window: the new password twice, then a confirmation that
/// sends the person to the sign-in. `token` is set at `serverUrl`, the link's server. The typed passwords stay in this
/// view; the shared model gets them on every change, to decide whether the form can be sent, and when it is sent.
public struct MacPasswordResetView: View {

    // MARK: - Dependencies
    @StateObject private var store: ScreenStore<PasswordResetState, PasswordResetAction, Never>
    @Environment(\.dismiss)
    private var dismiss

    // MARK: - State
    @State private var newPassword = ""
    @State private var repeated = ""
    @FocusState private var isNewFocused: Bool
    @FocusState private var isRepeatFocused: Bool

    // MARK: - Init
    public init(models: any ScreenModelFactory, serverUrl: String, token: String) {
        _store = StateObject(wrappedValue: ScreenStore(models.makePasswordReset(serverUrl: serverUrl, token: token)))
    }

    // MARK: - Body
    public var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text("passwordReset.title", bundle: .module)
                .font(MacTypography.sectionTitle)
                .accessibilityAddTraits(.isHeader)
            if store.state == .done { done } else { form }
            buttons.padding(.top, 20)
        }
        .font(MacTypography.body)
        .padding(24)
        .frame(width: 380)
        .interactiveDismissDisabled(store.state == .sending)
        .observing(store)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacSettingsIdentifiers.reset)
    }
}

// MARK: - Subviews
private extension MacPasswordResetView {

    var form: some View {
        VStack(alignment: .leading, spacing: 10) {
            LoginField(title: "passwordReset.newPassword") {
                SecureField(text: $newPassword, prompt: Text(verbatim: "")) {
                    Text("passwordReset.newPassword", bundle: .module)
                }
                .textContentType(.newPassword)
                .focused($isNewFocused)
                .macInitialFocus($isNewFocused)
                .onSubmit { isRepeatFocused = true }
                .onChange(of: newPassword) { edited() }
                .accessibilityIdentifier(MacSettingsIdentifiers.resetNewPassword)
            }
            LoginField(title: "passwordReset.repeat") {
                SecureField(text: $repeated, prompt: Text(verbatim: "")) {
                    Text("passwordReset.repeat", bundle: .module)
                }
                .textContentType(.newPassword)
                .focused($isRepeatFocused)
                .onSubmit(submit)
                .onChange(of: repeated) { edited() }
                .accessibilityIdentifier(MacSettingsIdentifiers.resetRepeat)
            }
            if let message = store.state.failureMessage {
                Text(verbatim: message)
                    .foregroundStyle(.red)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier(MacSettingsIdentifiers.resetMessage)
            }
        }
        .padding(.top, 16)
        .disabled(store.state == .sending)
    }

    var done: some View {
        Label { Text("passwordReset.done", bundle: .module) } icon: {
            Image(systemName: "checkmark.circle.fill").foregroundStyle(.green)
        }
        .padding(.top, 14)
        .accessibilityIdentifier(MacSettingsIdentifiers.resetDone)
    }

    var buttons: some View {
        HStack(spacing: 8) {
            if store.state == .sending { ProgressView().controlSize(.small) }
            Spacer()
            if store.state == .done {
                Button { dismiss() } label: { Text("passwordReset.signIn", bundle: .module) }
                    .macButton(.primary)
                    .keyboardShortcut(.defaultAction)
                    .accessibilityIdentifier(MacSettingsIdentifiers.resetSignIn)
            } else {
                Button { dismiss() } label: { Text("passwordReset.cancel", bundle: .module) }
                    .macButton(.second())
                    .keyboardShortcut(.cancelAction)
                    .disabled(store.state == .sending)
                    .accessibilityIdentifier(MacSettingsIdentifiers.resetCancel)
                Button(action: submit) { Text("passwordReset.submit", bundle: .module) }
                    .macButton(.primary)
                    .keyboardShortcut(.defaultAction)
                    .disabled(!store.state.canSubmit)
                    .accessibilityIdentifier(MacSettingsIdentifiers.resetSubmit)
            }
        }
    }

    func edited() { store.send(.edited(newPassword: newPassword, repeated: repeated)) }

    func submit() { store.send(.submit(newPassword: newPassword, repeated: repeated)) }
}

// MARK: - Copy
extension PasswordResetState {

    /// Whether the form can be sent, as the shared model decided.
    var canSubmit: Bool {
        switch self {
        case .editing(let canSubmit), .refused(_, let canSubmit), .failed(_, let canSubmit): canSubmit
        case .sending, .done: false
        }
    }

    /// The failure under the fields; nil when there is none.
    var failureMessage: String? {
        switch self {
        case .editing, .sending, .done: nil
        case .refused(.linkInvalid, _): String(localized: "passwordReset.error.linkInvalid", bundle: .module)
        case .refused(.linkExpired, _): String(localized: "passwordReset.error.linkExpired", bundle: .module)
        case .refused(.linkUsed, _): String(localized: "passwordReset.error.linkUsed", bundle: .module)
        case .refused(.weakPassword, _): String(localized: "passwordReset.error.weakPassword", bundle: .module)
        case .failed(.unavailable, _): String(localized: "passwordReset.error.unavailable", bundle: .module)
        case .failed: String(localized: "passwordReset.error.unexpected", bundle: .module)
        }
    }
}

// MARK: - Preview
#Preview {
    let models = ScriptedScreenModelFactory()
    models.passwordReset = { _, _ in
        ScriptedPasswordResetScreenModel(state: .refused(.linkExpired, canSubmit: false))
    }
    return MacPasswordResetView(models: models, serverUrl: "https://alldots.app", token: "t")
}
