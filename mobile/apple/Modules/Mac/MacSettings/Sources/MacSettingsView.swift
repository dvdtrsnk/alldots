import CoreKit
import DesignSystem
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
    /// The changes the server refused after the device had shown them as made.
    @StateObject private var sync: ScreenStore<SyncStatusState, SyncStatusAction, Never>
    @State private var moduleFailure: Failed?
    @State private var refused: Failed?
    /// How many times a refusal came, which makes the page that shows the refused value read the stored one.
    @State private var refusals = 0
    @Environment(\.controlActiveState)
    private var activeState
    @State private var trashHasSelection = false

    // MARK: - Init
    public init(selection: Binding<MacSettingsPage>, models: any ScreenModelFactory) {
        _selection = selection
        self.models = models
        _profile = StateObject(wrappedValue: ScreenStore(models.makeProfile()))
        _accounts = StateObject(wrappedValue: ScreenStore(models.makeInternetAccounts()))
        _sync = StateObject(wrappedValue: ScreenStore(models.makeSyncStatus()))
        _modules = StateObject(wrappedValue: ScreenStore(models.makeAppModulesSettings()))
    }

    // MARK: - Body
    public var body: some View {
        HStack(spacing: 0) {
            SettingsSidebar(
                selection: $selection, profile: profile.state, appBlocking: showsAppBlocking,
                takesArrows: !trashHasSelection
            )
            MacColors.separator.frame(width: 1)
            VStack(spacing: 0) {
                header
                page
                    .id(selection)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .overlay(alignment: .top) { scrollEdge }
            }
        }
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
        .onChange(of: sync.state.refused) { old, new in
            guard let change = Self.newRefusal(in: new, after: old) else { return }
            refusals += 1
            // A change made in a main window is told there; under a sheet the window is active and not the key one.
            if activeState != .inactive { refused = Failed(kind: change.reason) }
        }
        // The calendars tell it themselves, because it cannot show here under the sheet of one.
        .settingsFailure("notifications.failed", selection == .calendars ? nil : refused) { refused = nil }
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
                    .buttonStyle(.macIcon)
                    .keyboardShortcut("[")
                    .macHelp(Text("settings.back", bundle: .module))
                    .accessibilityIdentifier(MacSettingsIdentifiers.back)
            }
            Text(verbatim: selection.title)
                .font(.system(size: 15, weight: .semibold))
                .lineLimit(1)
                .accessibilityAddTraits(.isHeader)
        }
        .padding(.leading, selection.row == selection ? 20 : 12)
        .frame(maxWidth: .infinity, minHeight: 48, maxHeight: 48, alignment: .leading)
        // A form leaves room at its top, which belongs to the header already.
        .padding(.bottom, -Self.formMargin)
    }

    /// Rows that scroll under the header fade there.
    var scrollEdge: some View {
        LinearGradient(colors: [MacColors.page, MacColors.page.opacity(0)], startPoint: .top, endPoint: .bottom)
            .frame(height: Self.formMargin)
            .allowsHitTesting(false)
    }

    static var formMargin: CGFloat { 12 }

    @ViewBuilder var page: some View {
        switch selection {
        case .profile: ProfilePage(store: profile) { selection = $0 }
        case .internetAccounts: InternetAccountsPage(store: accounts) { selection = $0 }
        case .internetAccount(let id): InternetAccountPage(accountId: id, models: models) { selection = $0 }
        case .calendars: CalendarsPage(models: models, refused: $refused)
        case .notifications: NotificationsPage(models: models).id(refusals)
        case .appearance: AppearancePage()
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

// MARK: - Refusals
extension MacSettingsView {

    /// The change that was refused since the list was `old`; nil when the person only retried or discarded some.
    static func newRefusal(in new: [RefusedChange], after old: [RefusedChange]) -> RefusedChange? {
        new.last { change in !old.contains { $0.id == change.id } }
    }
}
