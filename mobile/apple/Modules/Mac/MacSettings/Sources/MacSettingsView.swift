import CoreKit
import MacKit
import SwiftUI

/// The content of the Settings window: the pages in a sidebar and the selected one beside it. The app owns the window
/// and `selection`, so that a link anywhere in the app can open a page of it.
public struct MacSettingsView: View {

    // MARK: - Dependencies
    @Binding private var selection: MacSettingsPage
    private let models: any ScreenModelFactory
    /// The person and the figures of the badges, which the sidebar and two of the pages show.
    @StateObject private var profile: ScreenStore<ProfileState, ProfileAction, AccountPage>
    /// Which app modules are on, for the row of App blocking and the page of the modules.
    @StateObject private var modules: ScreenStore<
        AppModulesSettingsState, AppModulesSettingsAction, AppModulesSettingsEffect
    >
    /// The internet accounts, kept while the window is open: the older mail of an account just added is indexed from
    /// here for as long as the model lives.
    @StateObject private var accounts: InternetAccountsStore
    /// The browser of a sign-in of `accounts`, which waits for its outcome as long as it lives.
    @StateObject private var signIn = ShownSignIn()
    /// The changes the server refused after the device had shown them as made.
    @StateObject private var sync: SyncStatusStore
    @StateObject private var told: ToldRefusals
    /// The waiting invitations, kept for the badge on every page.
    @StateObject private var invitations: ProjectInvitationsStore
    @Environment(\.macNavigator)
    private var navigator
    @State private var moduleFailure: Failed?
    /// How many times a refusal came, which makes the page that shows the refused value read the stored one.
    @State private var refusals = 0
    @State private var trashHasSelection = false

    // MARK: - Init
    public init(selection: Binding<MacSettingsPage>, models: any ScreenModelFactory) {
        _selection = selection
        self.models = models
        _profile = StateObject(wrappedValue: ScreenStore(models.makeProfile()))
        _accounts = StateObject(wrappedValue: ScreenStore(models.makeInternetAccounts()))
        _sync = StateObject(wrappedValue: ScreenStore(models.makeSyncStatus()))
        _told = StateObject(wrappedValue: ToldRefusals())
        _invitations = StateObject(wrappedValue: ScreenStore(models.makeProjectInvitations()))
        _modules = StateObject(wrappedValue: ScreenStore(models.makeAppModulesSettings()))
    }

    // MARK: - Body
    public var body: some View {
        HStack(spacing: 0) {
            SettingsSidebar(
                selection: $selection, profile: profile.state, appBlocking: showsAppBlocking,
                takesArrows: !trashHasSelection, invitations: invitations.state.invitations.count
            )
            // Over the page, whose bar would hide the shadow of the glass at the top.
            .zIndex(1)
            page
                .id(selection)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .macPageBar { header }
        }
        .background(MacColors.page)
        .font(MacTypography.body)
        .ignoresSafeArea(edges: .top)
        .navigationTitle(Text(verbatim: selection.title))
        .observing(profile)
        .observing(modules) { effect in
            switch effect {
            case .failed(let kind): moduleFailure = Failed(kind: kind)
            }
        }
        .observing(sync)
        .observing(invitations) { effect in
            switch effect {
            case .openProject(let projectId, let spaceId, let name):
                navigator.openSharedProject(id: projectId, spaceId: spaceId, name: name)
            }
        }
        .onChange(of: sync.state.refused) { old, new in
            if ToldRefusals.hasNew(in: new, after: old) { refusals += 1 }
        }
        .modifier(RefusalAlert(sync: sync, told: told))
        .settingsFailure("profile.failed.title", moduleFailure) { moduleFailure = nil }
        .settingsFailure("profile.failed.title", profile.state.writeFailure) { profile.send(.dismissFailure) }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacSettingsIdentifiers.window)
    }
}

// MARK: - Subviews
private extension MacSettingsView {

    var showsAppBlocking: Bool {
        selection == .appBlocking || modules.state.modules.contains { $0.key == .appBlocking && $0.enabled }
    }

    var header: some View {
        HStack(spacing: 4) {
            if selection.row != selection {
                Button { selection = selection.row } label: { Image(systemName: "chevron.left") }
                    .macButton(.icon)
                    .keyboardShortcut("[")
                    .macHelp(Text("settings.back", bundle: .module))
                    .accessibilityIdentifier(MacSettingsIdentifiers.back)
            }
            Text(verbatim: selection.title)
                .font(.title3.weight(.semibold))
                .lineLimit(1)
                .accessibilityAddTraits(.isHeader)
        }
        .padding(.leading, selection.row == selection ? 20 : 12)
        .frame(maxWidth: .infinity, minHeight: MacMetrics.pageHeaderHeight, alignment: .leading)
        .padding(.top, MacMetrics.Spacing.tiny)
    }

    @ViewBuilder var page: some View {
        switch selection {
        case .profile: ProfilePage(store: profile) { selection = $0 }
        case .internetAccounts: InternetAccountsPage(store: accounts, signIn: signIn) { selection = $0 }
        case .internetAccount(let id): InternetAccountPage(accountId: id, models: models) { selection = $0 }
        case .calendars: CalendarsPage(models: models, sync: sync, told: told)
        case .projectInvitations: ProjectInvitationsPage(store: invitations)
        case .notifications: NotificationsPage(models: models).id(refusals)
        case .appearance: AppearancePage()
        case .shortcuts: ShortcutsPage()
        case .modules: ModulesPage(store: modules) { selection = $0 }
        case .devices: DevicesPage(models: models)
        case .aiUsage: UsagePage(models: models)
        case .semp: SempSettingsPage(store: profile)
        case .appBlocking: AppBlockingPage(models: models) { selection = $0 }.id(refusals)
        case .trash: TrashList(models: models, hasSelection: $trashHasSelection)
        case .about: AboutPage(models: models, profile: profile.state)
        }
    }
}
