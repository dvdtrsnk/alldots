import AccountFeature
import CoreKit
import SharingFeature
import SpacesFeature
import SwiftUI

/// The sheet of the profile and settings: the profile, and the account screens it leads to on a stack of the sheet's
/// own. The profile button of the Overview opens it on the profile; the Mail screens open it on the internet accounts.
/// The profile's toolbar opens the debug menu (`DebugMenuAccess`): the dev build always shows it, the production build
/// after the version label below the profile is tapped seven times.
struct ProfileSheet: View {

    // MARK: - Dependencies
    private let models: any ScreenModelFactory
    private let navigation: NavigationContext
    private let notifications: AppNotifications?

    // MARK: - State
    @StateObject private var path: AccountPath
    @StateObject private var debugAccess = DebugMenuAccess()
    @Environment(\.dismiss)
    private var dismiss

    // MARK: - Init
    /// `opening` are the pages the sheet shows over the profile when it opens.
    init(
        opening: [ProfileSheetPage] = [],
        models: any ScreenModelFactory,
        navigation: NavigationContext,
        notifications: AppNotifications?
    ) {
        _path = StateObject(wrappedValue: AccountPath(pages: opening))
        self.models = models
        self.navigation = navigation
        self.notifications = notifications
    }

    // MARK: - Body
    var body: some View {
        let router = AppAccountRouter(
            path: path,
            context: navigation,
            dismissSheet: { dismiss() },
            requestPermission: { [notifications] in Task { await notifications?.requestPermission() } }
        )
        let spacesRouter = AppSpacesRouter(path: path)
        NavigationStack(path: $path.pages) {
            SharingScreenFactory.invitations(
                style: .section,
                makeModel: { [models] in models.makeProjectInvitations() },
                router: AppSharingRouter(context: navigation),
                content: { [models] invitations in
                    AccountScreenFactory.profile(
                        invitations: invitations,
                        makeModel: { models.makeProfile() },
                        router: router
                    )
                }
            )
                .toolbar {
                    if debugAccess.isAvailable {
                        ToolbarItem(placement: .navigation) {
                            Button { router.showDebugMenu() } label: {
                                Label { Text("debug.title") } icon: { Image(systemName: "ladybug") }
                            }
                            .accessibilityIdentifier(AppIdentifiers.debugOpen)
                        }
                    }
                }
                .safeAreaInset(edge: .bottom) {
                    Text(Self.versionLabel)
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 8)
                        .contentShape(Rectangle())
                        .onTapGesture { debugAccess.registerVersionTap() }
                        .accessibilityIdentifier(AppIdentifiers.profileVersion)
                }
                .navigationDestination(for: ProfileSheetPage.self) { [models] page in
                    Self.destination(page, models, router: router, spacesRouter: spacesRouter)
                }
        }
    }
}

// MARK: - Subviews
extension ProfileSheet {

    /// The app's version and build, for example `0.1.0 (12)`; the dev build says so.
    static var versionLabel: String {
        let info = Bundle.main.infoDictionary
        let version = info?["CFBundleShortVersionString"] as? String ?? ""
        let build = info?["CFBundleVersion"] as? String ?? ""
        let suffix = BuildVariant.current == .dev ? " dev" : ""
        return "\(version) (\(build))\(suffix)"
    }

    @ViewBuilder
    static func destination(
        _ page: ProfileSheetPage,
        _ models: any ScreenModelFactory,
        router: AppAccountRouter,
        spacesRouter: AppSpacesRouter
    ) -> some View {
        switch page {
        case .page(let page):
            Self.page(page, models, router: router, spacesRouter: spacesRouter)
        case .spaceSettings(let spaceId):
            SpacesScreenFactory.spaceSettings(
                makeModel: { models.makeSpaceSettings(spaceId: spaceId) },
                router: spacesRouter
            )
        case .internetAccount(let accountId):
            AccountScreenFactory.internetAccount(
                makeModel: { models.makeInternetAccount(accountId: accountId) },
                router: router
            )
        case .debug:
            DebugMenuScreen(
                openAlarms: { router.showDebugAlarms() },
                makeServerEnvironment: { models.makeServerEnvironment() }
            )
        case .debugAlarms:
            DebugAlarmScreen(
                makeModel: { models.makeDebugAlarms() },
                makeWakeSettings: { models.makeWakeSettings() }
            )
        }
    }

    @ViewBuilder
    static func page(
        _ page: AccountPage,
        _ models: any ScreenModelFactory,
        router: AppAccountRouter,
        spacesRouter: AppSpacesRouter
    ) -> some View {
        switch page {
        case .spaces:
            SpacesScreenFactory.spaces(makeModel: { models.makeSpaces() }, router: spacesRouter)
        case .devices:
            AccountScreenFactory.devices { models.makeDevices() }
        case .notifications:
            AccountScreenFactory.notificationSettings(makeModel: { models.makeNotificationSettings() }, router: router)
        case .modules:
            AccountScreenFactory.appModulesSettings(makeModel: { models.makeAppModulesSettings() }, router: router)
        case .aiUsage:
            AccountScreenFactory.aiUsage { models.makeAiUsage() }
        case .trash:
            AccountScreenFactory.trash { models.makeTrash() }
        case .appearance:
            AccountScreenFactory.appearance()
        case .internetAccounts:
            AccountScreenFactory.internetAccounts(makeModel: { models.makeInternetAccounts() }, router: router)
        case .sempStatus:
            // The router closes the sheet and opens it on the Overview stack; it is never pushed here.
            EmptyView()
        }
    }
}
