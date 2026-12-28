import CoreKit
import DesignSystem
import MacKit
import MacSettings
import SwiftUI

/// The page the Settings window shows.
@MainActor
final class MacSettingsSelection: ObservableObject {

    @Published var page = MacSettingsPage.profile
}

/// The content of the Settings window, with the environment of a page.
struct MacSettingsHost: View {

    // MARK: - Dependencies
    @ObservedObject var selection: MacSettingsSelection
    let pages: MacPageFactory
    let navigation: MacSettingsNavigation
    let notifications: MacNotifications

    // MARK: - Body
    var body: some View {
        MacSettingsView(selection: $selection.page, models: pages.models)
            .environment(\.macNavigator, MacNavigator(navigation))
            .environment(\.macPages, pages)
            .environment(\.screenModels, pages.models)
            .environment(\.macPagePlacement, .window)
            .environment(\.requestNotificationPermission) { [notifications] in
                await notifications.requestPermission()
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(MacColors.page)
            .tint(Theme.Colors.appAccent)
    }
}

/// The shell of the Settings window: a page of the settings opens in it, every other page in a main window.
@MainActor
final class MacSettingsNavigation {

    // MARK: - Dependencies
    private weak var windows: MacWindows?

    // MARK: - Init
    init(windows: MacWindows) {
        self.windows = windows
    }
}

// MARK: - Protocol conformance
extension MacSettingsNavigation: MacNavigating {

    func open(_ destination: MacDestination, _ disposition: MacDisposition) {
        if case .settings(let page) = destination {
            windows?.openSettings(page)
        } else {
            windows?.show(destination, disposition)
        }
    }

    func showSemp(_ place: MacSempPlace?, about objects: [SempTarget]) {
        windows?.inFront { $0.showSemp(place, about: objects) }
    }

    func goBack() {}

    func goForward() {}

    func leave() {}

    func closePeek() {}

    func create(_ what: MacQuickCreate) { windows?.inFront { $0.create(what) } }

    func showSharing(projectId: String) { windows?.inFront { $0.showSharing(projectId: projectId) } }

    func openSharedProject(id: String, spaceId: String, name: String?) {
        windows?.inFront { $0.openSharedProject(id: id, spaceId: spaceId, name: name) }
    }

    func endCreate() {}
}
