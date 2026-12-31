import AppKit
import CoreKit
import MacKit

/// The life of the app: it makes the app's composition, opens the windows and hands them what the system delivers.
@MainActor
final class MacAppDelegate: NSObject, NSApplicationDelegate {

    // MARK: - Properties
    /// Nil in a test run, which hosts its tests in this app: the app then reads no session and opens no window.
    private var composition: MacAppComposition?
    private var windows: MacWindows?
    private var mainMenu: MacMainMenu?
    private var appearance: MacAppearance?
    /// What is open in windows the areas have on their own.
    var openWork = MacOpenWork.shared

    // MARK: - Launch
    func applicationWillFinishLaunching(_ notification: Notification) {
        NSWindow.allowsAutomaticWindowTabbing = false
        guard !Self.runsTests else { return }
        #if DEBUG
        DebugConnection.applyLaunchArgument()
        #endif
        let composition = MacAppComposition()
        let windows = MacWindows(composition: composition)
        let menu = MacMainMenu(windows: windows, composition: composition)
        NSApp.mainMenu = menu.menu
        self.composition = composition
        self.windows = windows
        mainMenu = menu
        appearance = MacAppearance()
        MacVimController.shared.start()
        composition.start()
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        windows?.openStored()
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        guard openWork.hasWork else { return .terminateNow }
        Task { sender.reply(toApplicationShouldTerminate: await openWork.finish()) }
        return .terminateLater
    }

    func applicationWillTerminate(_ notification: Notification) {
        windows?.terminate()
    }

    func applicationDidBecomeActive(_ notification: Notification) {
        guard let composition else { return }
        CaptureSending.shared.appBecameActive()
        composition.becameActive()
    }

    // MARK: - Windows
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }

    /// A click on the Dock icon brings a window back when the last one was closed.
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows: Bool) -> Bool {
        guard !hasVisibleWindows else { return true }
        windows?.reopen()
        return false
    }

    func applicationDockMenu(_ sender: NSApplication) -> NSMenu? { mainMenu?.dockMenu }

    // MARK: - Links
    func application(_ application: NSApplication, open urls: [URL]) {
        urls.forEach { composition?.openLink($0) }
    }

    func application(
        _ application: NSApplication,
        continue userActivity: NSUserActivity,
        restorationHandler: @escaping ([any NSUserActivityRestoring]) -> Void
    ) -> Bool {
        guard userActivity.activityType == NSUserActivityTypeBrowsingWeb, let url = userActivity.webpageURL else {
            return false
        }
        return composition?.openLink(url) ?? false
    }

    // MARK: - Private
    private static let runsTests = ProcessInfo.processInfo.environment["XCTestConfigurationFilePath"] != nil
}
