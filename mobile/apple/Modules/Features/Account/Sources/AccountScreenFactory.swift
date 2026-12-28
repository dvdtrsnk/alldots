import CoreKit
import SwiftUI

/// The screens of the Account feature: the profile and the screens below it. A screen calls `makeModel` once, when
/// SwiftUI creates its `@StateObject`, and owns that model for as long as SwiftUI keeps the screen.
@MainActor
public enum AccountScreenFactory {

    // MARK: - Screens
    /// `invitations` is drawn under the identity of the account, and may show nothing.
    public static func profile(
        invitations: AnyView? = nil,
        makeModel: @escaping @MainActor () -> any ProfileScreenModel,
        router: any AccountRouting
    ) -> some View {
        ProfileScreen(
            viewModel: ProfileViewModel(model: makeModel(), router: router),
            invitations: invitations
        )
    }

    /// The look of the app on this device, which needs no shared model.
    public static func appearance() -> some View {
        AppearanceScreen()
    }

    public static func devices(makeModel: @escaping @MainActor () -> any DevicesScreenModel) -> some View {
        DevicesScreen(viewModel: DevicesViewModel(model: makeModel()))
    }

    public static func notificationSettings(
        makeModel: @escaping @MainActor () -> any NotificationSettingsScreenModel,
        router: any AccountRouting
    ) -> some View {
        NotificationSettingsScreen(viewModel: NotificationSettingsViewModel(model: makeModel(), router: router))
    }

    /// The app modules and a switch for each, with the confirmation before one is switched off.
    public static func appModulesSettings(
        makeModel: @escaping @MainActor () -> any AppModulesSettingsScreenModel,
        router: any AccountRouting
    ) -> some View {
        AppModulesSettingsScreen(viewModel: AppModulesSettingsViewModel(model: makeModel(), router: router))
    }

    /// The landing page and the wait of a pause before opening another app, the shortcuts that add the automation which
    /// starts one, and what the pauses add up to. The shortcut files live in the app, so `shortcutFile` answers the
    /// file to hand to Shortcuts (nil when there is none) and `recognisedApps` the number of apps the app knows.
    public static func appBlockingSettings(
        recognisedApps: Int,
        shortcutFile: @escaping @MainActor (AppBlockingShortcutKind) -> URL?,
        makeModel: @escaping @MainActor () -> any AppBlockingSettingsScreenModel
    ) -> some View {
        AppBlockingSettingsScreen(
            recognisedApps: recognisedApps,
            shortcutFile: shortcutFile,
            viewModel: AppBlockingSettingsViewModel(model: makeModel())
        )
    }

    public static func aiUsage(makeModel: @escaping @MainActor () -> any AiUsageScreenModel) -> some View {
        AiUsageScreen(viewModel: AiUsageViewModel(model: makeModel()))
    }

    public static func trash(makeModel: @escaping @MainActor () -> any TrashScreenModel) -> some View {
        TrashScreen(viewModel: TrashViewModel(model: makeModel()))
    }

    /// The internet accounts with their services, and the sheet that adds one.
    public static func internetAccounts(
        makeModel: @escaping @MainActor () -> any InternetAccountsScreenModel,
        router: any AccountRouting
    ) -> some View {
        InternetAccountsScreen(viewModel: InternetAccountsViewModel(model: makeModel(), router: router))
    }

    /// One internet account with its Mail and Calendars switches, its settings and its removal.
    public static func internetAccount(
        makeModel: @escaping @MainActor () -> any InternetAccountScreenModel,
        router: any AccountRouting
    ) -> some View {
        InternetAccountScreen(viewModel: InternetAccountViewModel(model: makeModel(), router: router))
    }
}
