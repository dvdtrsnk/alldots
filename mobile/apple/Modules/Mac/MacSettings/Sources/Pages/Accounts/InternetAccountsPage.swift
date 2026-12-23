import AuthenticationServices
import CoreKit
import DesignSystem
import MacKit
import SwiftUI

typealias InternetAccountsStore = ScreenStore<
    InternetAccountsState, InternetAccountsAction, InternetAccountsEffect
>

/// The internet accounts, each with what its Mail and Calendars are doing. A row opens the account; an account whose
/// sign-in a service no longer accepts signs in again from its row, in a browser for Google and Microsoft and with its
/// password otherwise. The button adds an account in a sheet.
struct InternetAccountsPage: View {

    // MARK: - Dependencies
    @ObservedObject var store: InternetAccountsStore
    /// The browser of a sign-in, which goes on while another page of the window shows.
    let signIn: ShownSignIn
    let open: (MacSettingsPage) -> Void
    @Environment(\.webAuthenticationSession)
    private var webAuthenticationSession
    @Environment(\.authorizationController)
    private var authorizationController
    @State private var isAdding = false

    // MARK: - Body
    var body: some View {
        content
            .observing(store) { effect in
                switch effect {
                case .openAccount(let id):
                    isAdding = false
                    open(.internetAccount(id: id))
                case .connected: isAdding = false
                case .openSignIn(let url): showBrowser(url)
                }
            }
            .task {
                if store.currentState.phase == .content { store.send(.refresh) }
                // A name written as the page of an account was left may reach the server after that.
                guard (try? await Task.sleep(for: .seconds(1))) != nil else { return }
                store.send(.refresh)
            }
            .sheet(isPresented: $isAdding) { AddInternetAccountSheet(store: store) }
            .passwordSignIn(store.state.passwordSignIn) { store.send(.passwordSignIn($0)) }
            .settingsFailure("profile.failed.title", message: store.state.signInFailure?.message) {
                store.send(.dismissSignInFailure)
            }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(MacSettingsIdentifiers.accounts)
    }

    // MARK: - Private
    private func showBrowser(_ url: String) {
        let system = SystemSignIn(webAuthenticationSession, authorizationController)
        signIn.show { [store] in
            let outcome = await system.openBrowser(url)
            guard !Task.isCancelled else { return }
            store.send(InternetAccountsAction(outcome), keepingWhile: { $0.signingIn || $0.connecting })
        }
    }
}

// MARK: - Subviews
private extension InternetAccountsPage {

    @ViewBuilder var content: some View {
        switch store.state.phase {
        case .loading: MacStatusView(.loading)
        case .failure(let failure): MacStatusView(.failure(failure) { store.send(.retry) })
        case .content: list
        }
    }

    var list: some View {
        SettingsForm {
            Section {
                if store.state.accounts.isEmpty {
                    Text("internetAccounts.empty", bundle: .module).foregroundStyle(.secondary)
                }
                ForEach(store.state.accounts, content: row)
            } footer: {
                VStack(alignment: .leading, spacing: 12) {
                    SettingsFooter("internetAccounts.footer")
                    HStack {
                        Button { store.send(.refresh) } label: { Text("internetAccounts.refresh", bundle: .module) }
                            .keyboardShortcut("r")
                            .disabled(store.state.refreshing)
                            .help("⌘R")
                            .accessibilityIdentifier(MacSettingsIdentifiers.accountsRefresh)
                        Spacer()
                        Button { isAdding = true } label: { Text("internetAccounts.addEllipsis", bundle: .module) }
                            .accessibilityIdentifier(MacSettingsIdentifiers.accountsAdd)
                    }
                }
            }
        }
    }

    func row(_ account: InternetAccountItem) -> some View {
        HStack(spacing: 12) {
            Button { store.send(.open(accountId: account.id)) } label: {
                HStack(spacing: 12) {
                    InternetAccountProviderBadge(provider: account.provider, size: 32)
                    details(account)
                    Spacer(minLength: 0)
                }
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier(MacSettingsIdentifiers.accountRowPrefix + account.id)
            if account.canSignInAgain {
                Button { store.send(.signInAgain(accountId: account.id)) } label: {
                    Label {
                        Text("internetAccount.signInAgain", bundle: .module)
                    } icon: {
                        Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.orange)
                    }
                }
                .disabled(store.state.signingIn)
                .accessibilityIdentifier(MacSettingsIdentifiers.accountSignInAgainPrefix + account.id)
            }
            Button { store.send(.open(accountId: account.id)) } label: {
                Image(systemName: "chevron.right").font(.system(size: 11, weight: .semibold))
                    .foregroundStyle(.tertiary)
                    .frame(width: 16, height: 32)
                    .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityHidden(true)
        }
        .padding(.vertical, 2)
    }

    func details(_ account: InternetAccountItem) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Text(verbatim: account.name).fontWeight(.medium)
                if let address = account.address, address != account.name {
                    Text(verbatim: address).foregroundStyle(.secondary)
                }
            }
            .lineLimit(1)
            .help([account.name, account.address].compactMap { $0 }.joined(separator: "\n"))
            HStack(spacing: 14) {
                InternetServiceStatusLabel(service: .mail, status: account.mail)
                InternetServiceStatusLabel(service: .calendars, status: account.calendars)
            }
            if let indexing = store.state.historyIndexing, indexing.accountId == account.id {
                Text(verbatim: Self.words(for: indexing))
                    .font(MacTypography.caption)
                    .foregroundStyle(.secondary)
                    .accessibilityIdentifier(MacSettingsIdentifiers.accountHistoryPrefix + account.id)
            }
        }
    }
}

// MARK: - Words
extension InternetAccountsPage {

    /// What the indexing of the older mail of a just connected account has done.
    static func words(for indexing: InternetHistoryIndexing) -> String {
        guard indexing.foldersTotal > 0 else {
            return String(localized: "internetAccounts.history.waiting", bundle: .module)
        }
        return SettingsWords.text(
            "internetAccounts.history.progress", indexing.foldersDone, indexing.foldersTotal,
            indexing.messagesUploaded
        )
    }
}

// MARK: - Browser
extension InternetAccountsAction {

    /// The report of how the browser of a sign-in ended.
    init(_ outcome: SystemSignIn.BrowserOutcome) {
        self = switch outcome {
        case .returned(let url): .signInReturned(callbackUrl: url)
        case .cancelled: .signInCancelled
        case .failed: .signInFailed
        }
    }
}

// MARK: - Preview
#Preview {
    let model = ScriptedInternetAccountsScreenModel(state: InternetAccountsState(
        phase: .content,
        accounts: [
            InternetAccountItem(
                id: "a1", name: "iCloud", address: "adam@icloud.com", provider: "icloud", mail: .syncing,
                calendars: .pending
            ),
            InternetAccountItem(
                id: "a2", name: "Work", address: "adam@firma.cz", provider: "generic",
                mail: .needsReauthorization, calendars: .off, canSignInAgain: true
            )
        ],
        historyIndexing: InternetHistoryIndexing(
            accountId: "a1", foldersDone: 2, foldersTotal: 5, messagesUploaded: 1_840
        )
    ))
    return InternetAccountsPage(store: ScreenStore(model), signIn: ShownSignIn()) { _ in }
        .frame(width: 600, height: 420)
}
