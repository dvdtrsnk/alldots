import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// The person who is signed in: the name and address, the link that changes the password, the devices and the
/// sign-out. A failed summary leaves the rest usable.
struct ProfilePage: View {

    // MARK: - Dependencies
    @ObservedObject var store: ScreenStore<ProfileState, ProfileAction, AccountPage>
    let open: (MacSettingsPage) -> Void
    @State private var confirmsSignOut = false

    // MARK: - Body
    var body: some View {
        SettingsForm {
            identity
            if state.phase == .error { failure }
            account
            session
        }
        .confirmationDialog(
            Text("profile.signOut.confirm", bundle: .module), isPresented: $confirmsSignOut, titleVisibility: .visible
        ) {
            Button(role: .destructive) { signOut() } label: { Text("profile.signOut", bundle: .module) }
        } message: {
            if state.unsentChanges > 0 {
                Text(verbatim: SettingsWords.text("profile.signOut.unsent", state.unsentChanges))
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacSettingsIdentifiers.profile)
    }
}

// MARK: - Subviews
private extension ProfilePage {

    var state: ProfileState { store.state }

    /// What is open outside the pages is saved first, or the person decides to stay.
    func signOut() {
        MacOpenWork.shared.signOut { store.send(.signOut) }
    }

    var identity: some View {
        Section {
            HStack(spacing: 14) {
                ProfileAvatar(name: state.name, email: state.email, size: 56)
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: state.name ?? state.email ?? "").font(MacTypography.sectionTitle)
                    if let detail = identityDetail { Text(verbatim: detail).foregroundStyle(.secondary) }
                }
                .textSelection(.enabled)
            }
            .padding(.vertical, 6)
        }
    }

    /// Under the name the address; without a name the address is the title, and the server is under it.
    var identityDetail: String? {
        state.name == nil ? AccountFormat.host(of: state.serverUrl) : state.email
    }

    var failure: some View {
        Section {
            HStack {
                SettingsNotice(title: Text(verbatim: state.failure.macMessage))
                Spacer()
                Button { store.send(.retry) } label: { Text("common.retry", bundle: .module) }
            }
        }
    }

    var account: some View {
        Section {
            LabeledContent {
                Button { store.send(.requestPasswordReset, keepingWhile: { $0.resetPhase == .sending }) } label: {
                    Text("profile.password.send", bundle: .module)
                }
                .disabled(state.resetPhase == .sending || state.email == nil)
                .accessibilityIdentifier(MacSettingsIdentifiers.password)
            } label: {
                SettingsLabel(Text("profile.row.password", bundle: .module), detail: passwordDetail)
            }
            if let figures = state.figures {
                LabeledContent {
                    Button { open(.devices) } label: { Text("profile.show", bundle: .module) }
                } label: {
                    SettingsLabel(
                        Text("profile.row.devices", bundle: .module),
                        detail: Text(verbatim: String(localized: "profile.devices \(figures.activeSessions)",
                                                      bundle: .module))
                    )
                }
            }
        } header: {
            Text("profile.section.account", bundle: .module)
        }
    }

    var passwordDetail: Text {
        switch state.resetPhase {
        case .idle, .sending: Text("profile.password.hint", bundle: .module)
        case .sent: Text(verbatim: SettingsWords.text("profile.password.sent", state.email ?? ""))
        case .failed: Text("profile.password.failed", bundle: .module).foregroundStyle(Theme.Colors.destructive)
        }
    }

    var session: some View {
        Section {
            LabeledContent {
                Button(role: .destructive) { confirmsSignOut = true } label: {
                    Text("profile.signOut", bundle: .module)
                }
                .accessibilityIdentifier(MacSettingsIdentifiers.signOut)
            } label: {
                SettingsLabel("profile.signOut.title", detail: "profile.signOut.hint")
            }
        }
    }
}

// MARK: - Preview
#Preview {
    ProfilePage(
        store: ScreenStore(ScriptedProfileScreenModel(state: ProfileState(
            phase: .content, email: "adam@example.cz", name: "Adam Dvořák",
            figures: ProfileFigures(
                activeSessions: 4, mailAccountCount: 2, mailAccountsNeedingReauth: 1, trashCount: 7, problemCount: 2,
                aiCostMonthUsd: 24.12
            )
        ))),
        open: { _ in }
    )
    .frame(width: 600, height: 480)
}
