import AppKit
import CoreKit
import MacKit
import MacSettings
import MacShell
import SwiftUI

/// The windows of the app: any number of main windows, each with its own navigation, and one Settings window.
@MainActor
final class MacWindows: NSObject {

    // MARK: - Properties
    private let composition: MacAppComposition
    private var models: [NSWindow: MacWindowModel] = [:]
    private var settings: NSWindow?
    private let settingsSelection = MacSettingsSelection()

    // MARK: - Init
    init(composition: MacAppComposition) {
        self.composition = composition
        super.init()
        composition.notifications.openTarget = { [weak self] target in self?.show(target) }
        composition.undo.refused = { [weak self] in self?.showUndoRefusal() }
    }

    // MARK: - Reading
    /// The model of the main window in front.
    var active: MacWindowModel? {
        (NSApp.mainWindow ?? NSApp.orderedWindows.first { models[$0] != nil }).flatMap { models[$0] }
    }

    // MARK: - Opening
    func openFirst() {
        if models.isEmpty { open() }
    }

    @discardableResult
    func open(_ destination: MacDestination = .journal()) -> MacWindowModel {
        let model = MacWindowModel(destination: destination)
        model.openSettings = { [weak self] page in self?.openSettings(page) }
        model.openWindow = { [weak self] destination in self?.open(destination) }
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 1280, height: 800),
            styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
            backing: .buffered,
            defer: false
        )
        window.isReleasedWhenClosed = false
        window.titleVisibility = .hidden
        window.titlebarAppearsTransparent = true
        window.title = "Alldots"
        window.minSize = NSSize(width: 900, height: 600)
        window.delegate = self
        let controller = NSHostingController(rootView: MacSessionGate(composition: composition, window: model))
        // The window keeps the size the person gave it, whatever its page asks for.
        controller.sizingOptions = []
        window.contentViewController = controller
        window.setContentSize(NSSize(width: 1280, height: 800))
        window.center()
        models[window] = model
        window.makeKeyAndOrderFront(nil)
        return model
    }

    func openSettings(_ page: MacSettingsPage) {
        settingsSelection.page = page
        if settings == nil {
            let window = NSWindow(
                contentRect: NSRect(x: 0, y: 0, width: 820, height: 580),
                styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
                backing: .buffered,
                defer: false
            )
            window.isReleasedWhenClosed = false
            window.title = MacDestination.settings().kindTitle
            window.titlebarAppearsTransparent = true
            window.minSize = NSSize(width: 720, height: 480)
            window.delegate = self
            let controller = NSHostingController(rootView: MacSettingsHost(
                selection: settingsSelection, pages: composition.pages, navigation: MacSettingsNavigation(windows: self)
            ))
            controller.sizingOptions = []
            window.contentViewController = controller
            window.setContentSize(NSSize(width: 820, height: 580))
            window.center()
            settings = window
        }
        settings?.makeKeyAndOrderFront(nil)
    }

    /// The window a notification or a link of the Settings opens its page in: the one in front, or a new one.
    func show(_ destination: MacDestination, _ disposition: MacDisposition) {
        NSApp.activate()
        let model = active ?? open()
        model.open(destination, disposition)
        models.first { $0.value === model }?.key.makeKeyAndOrderFront(nil)
    }

    private func show(_ target: NotificationTarget) {
        switch target {
        case .event(let id): show(.item(kind: .event, id: id), .peek)
        case .task(let id): show(.item(kind: .task, id: id), .peek)
        case .invitations: show(.invitations, .current)
        }
    }

    private func showUndoRefusal() {
        let alert = NSAlert()
        alert.messageText = String(localized: "undo.failed.title")
        alert.informativeText = String(localized: "undo.failed.message")
        alert.addButton(withTitle: String(localized: "undo.failed.done"))
        if let window = NSApp.keyWindow { alert.beginSheetModal(for: window) } else { alert.runModal() }
    }
}

// MARK: - NSWindowDelegate
extension MacWindows: NSWindowDelegate {

    func windowWillReturnUndoManager(_ window: NSWindow) -> UndoManager? { composition.undo.manager }

    func windowWillClose(_ notification: Notification) {
        guard let window = notification.object as? NSWindow else { return }
        if window === settings { settings = nil }
        guard models.removeValue(forKey: window) != nil else { return }
        // The pages end their work with the window, not when AppKit lets go of it.
        window.contentViewController = nil
    }
}

/// The page the Settings window shows.
@MainActor
final class MacSettingsSelection: ObservableObject {

    @Published var page = MacSettingsPage.profile
}

/// The content of the Settings window, with the environment of a page.
private struct MacSettingsHost: View {

    @ObservedObject var selection: MacSettingsSelection
    let pages: MacPageFactory
    let navigation: MacSettingsNavigation

    var body: some View {
        MacSettingsView(selection: $selection.page, models: pages.models)
            .environment(\.macNavigator, MacNavigator(navigation))
            .environment(\.macPages, pages)
            .environment(\.screenModels, pages.models)
            .environment(\.macPagePlacement, .window)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .appAppearance()
    }
}

/// The shell of the Settings window: a page of the settings opens in it, every other page in a main window.
@MainActor
private final class MacSettingsNavigation: MacNavigating {

    private weak var windows: MacWindows?

    init(windows: MacWindows) {
        self.windows = windows
    }

    func open(_ destination: MacDestination, _ disposition: MacDisposition) {
        if case .settings(let page) = destination {
            windows?.openSettings(page)
        } else {
            windows?.show(destination, disposition)
        }
    }

    func showSemp(_ place: MacSempPlace?, about objects: [SempTarget]) {
        windows?.show(.semp(place ?? .latest), .current)
    }

    func goBack() {}

    func goForward() {}

    func leave() {}

    func closePeek() {}

    func create(_ what: MacQuickCreate) {}

    func endCreate() {}
}
