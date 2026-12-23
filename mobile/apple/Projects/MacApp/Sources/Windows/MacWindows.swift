import AppKit
import Combine
import CoreKit
import MacKit
import MacSettings
import MacShell
import SwiftUI

/// The windows of the app: any number of main windows, each with its own tabs, and one Settings window. The main
/// windows are stored as they change and come back after a relaunch.
@MainActor
final class MacWindows: NSObject {

    // MARK: - Main window
    /// A main window with the model of its navigation, which is made once someone is signed in.
    final class Main {

        let window: MacWindow
        let content: MacWindowContent
        var observation: AnyCancellable?

        init(window: MacWindow, content: MacWindowContent) {
            self.window = window
            self.content = content
        }
    }

    // MARK: - Properties
    /// Sends when the window in front, its page or what the page offers may have changed.
    let changes = PassthroughSubject<Void, Never>()
    private let composition: MacAppComposition
    private let defaults: UserDefaults
    fileprivate(set) var mains: [Main] = []
    private var settings: NSWindow?
    private let settingsSelection = MacSettingsSelection()
    private var saving: Task<Void, Never>?
    private var observations: Set<AnyCancellable> = []
    private var front: Set<AnyCancellable> = []
    /// Whether the app is quitting: the windows that close then are the ones to come back.
    private var isTerminating = false
    /// Whether the windows of the last run are back; a link that started the app waits for them.
    private var hasOpened = false
    private static let key = "macWindows"
    private static let appName = "Alldots"

    // MARK: - Init
    init(composition: MacAppComposition, defaults: UserDefaults = .standard) {
        self.composition = composition
        self.defaults = defaults
        super.init()
        composition.openWork.register(self)
        composition.notifications.openTarget = { [weak self] target in self?.show(target) }
        composition.undo.refused = { [weak self] in self?.showUndoRefusal() }
        composition.$shell.dropFirst()
            .sink { [weak self] shell in self?.shellChanged(to: shell) }
            .store(in: &observations)
        composition.$passwordReset.compactMap { $0 }
            .receive(on: DispatchQueue.main)
            .sink { [weak self] _ in MainActor.assumeIsolated { self?.showPasswordReset() } }
            .store(in: &observations)
        // The windows an area has on its own, as the editor of a message, have another delegate; with one of them in
        // front the commands of a page behind it must not be in the menu bar.
        for name in [NSWindow.didBecomeMainNotification, NSWindow.didResignMainNotification] {
            NotificationCenter.default.publisher(for: name)
                .receive(on: DispatchQueue.main)
                .sink { [weak self] _ in MainActor.assumeIsolated { self?.frontChanged() } }
                .store(in: &observations)
        }
    }

    // MARK: - Reading
    /// The model of the main window in front, nil while nobody is signed in.
    var active: MacWindowModel? { activeMain?.content.model }

    /// The model of the window that has the keyboard; nil when that is no main window.
    var keyModel: MacWindowModel? { mains.first { $0.window === NSApp.keyWindow }?.content.model }

    /// The main window the person sees first: another window of the app may be in front of it.
    fileprivate var frontMain: Main? {
        let behind = NSApp.orderedWindows.lazy.compactMap { shown in self.mains.first { $0.window === shown } }.first
        return activeMain ?? behind ?? mains.first
    }

    fileprivate var activeMain: Main? {
        let window = NSApp.mainWindow ?? NSApp.orderedWindows.first { shown in
            mains.contains { $0.window === shown }
        }
        return mains.first { $0.window === window }
    }
}

// MARK: - Opening
extension MacWindows {

    /// The windows of the last run, or one new window.
    func openStored() {
        hasOpened = true
        defer { showPasswordReset() }
        let stored = stored
        guard !stored.isEmpty else { return open() }
        // The first stored window was in front.
        for snapshot in stored.reversed() { open(snapshot: snapshot) }
    }

    func open() { open(snapshot: nil) }

    /// The app was opened again without a window on screen: a minimized one comes back, or the ones closed last.
    func reopen() {
        if let minimized = mains.first?.window { return minimized.deminiaturize(nil) }
        openStored()
    }

    /// Opens a window on `model`, beside the one in front.
    func open(_ model: MacWindowModel) {
        let main = make(snapshot: nil)
        main.content.model = model
        follow(main)
        main.window.makeKeyAndOrderFront(nil)
    }

    /// The profile is what "Settings" without a page names, which keeps the page the person was on last. Nobody
    /// signed in has no settings, only the system's panel about the app.
    func openSettings(_ page: MacSettingsPage) {
        guard composition.shell != nil else {
            if page == .about { NSApp.orderFrontStandardAboutPanel(nil) }
            return
        }
        if page != .profile { settingsSelection.page = page }
        let window = settings ?? makeSettings()
        settings = window
        window.makeKeyAndOrderFront(nil)
    }

    /// Opens `destination` in the window in front, or in a new one, for a link of the Settings or a notification.
    func show(_ destination: MacDestination, _ disposition: MacDisposition) {
        inFront { $0.open(destination, disposition) }
    }

    /// Runs `action` on the main window in front, which comes to the front of the app, or on a new one when none is
    /// open.
    func inFront(_ action: @escaping @MainActor (MacWindowModel) -> Void) {
        NSApp.activate()
        if mains.isEmpty { open() }
        guard let main = frontMain else { return }
        if main.window.isMiniaturized { main.window.deminiaturize(nil) }
        main.window.makeKeyAndOrderFront(nil)
        if let model = main.content.model { action(model) } else { main.content.waiting = action }
    }

    /// Shows the form of the password-reset link that was opened, in the window in front only.
    private func showPasswordReset() {
        guard hasOpened, let link = composition.passwordReset else { return }
        composition.passwordReset = nil
        NSApp.activate()
        if mains.isEmpty { open() }
        guard let main = frontMain else { return }
        if main.window.isMiniaturized { main.window.deminiaturize(nil) }
        main.window.makeKeyAndOrderFront(nil)
        main.content.passwordReset = link
    }

    /// The app is about to quit.
    func terminate() {
        save()
        isTerminating = true
    }

    private func open(snapshot: MacWindowSnapshot?) {
        let main = make(snapshot: snapshot)
        if let shell = composition.shell { fill(main, shell: shell) }
        main.window.makeKeyAndOrderFront(nil)
    }

    private func make(snapshot: MacWindowSnapshot?) -> Main {
        let window = MacWindow()
        window.title = Self.appName
        window.delegate = self
        let content = MacWindowContent(snapshot: snapshot)
        window.escape = { [weak content] in content?.model?.escape() ?? false }
        let controller = NSHostingController(rootView: MacSessionGate(composition: composition, content: content))
        // The window keeps the size the person gave it, whatever its page asks for.
        controller.sizingOptions = []
        window.contentViewController = controller
        window.setContentSize(NSSize(width: 1280, height: 800))
        if let frame = snapshot?.frame {
            window.setFrame(from: frame)
        } else if let front = activeMain?.window {
            window.setFrame(front.frame, display: false)
            window.setFrameTopLeftPoint(NSPoint(x: front.frame.minX + 26, y: front.frame.maxY - 26))
        } else {
            window.center()
        }
        window.placeButtons()
        let main = Main(window: window, content: content)
        mains.append(main)
        return main
    }

    private func makeSettings() -> NSWindow {
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 820, height: 580),
            styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
            backing: .buffered,
            defer: false
        )
        window.isReleasedWhenClosed = false
        window.title = MacDestination.settings().kindTitle
        // The page draws its title itself; the window's names it in the Window menu.
        window.titleVisibility = .hidden
        window.titlebarAppearsTransparent = true
        window.minSize = NSSize(width: 720, height: 480)
        // Its pages are one column of rows, which more width would only surround with nothing.
        window.maxSize = NSSize(width: 960, height: CGFloat.greatestFiniteMagnitude)
        window.collectionBehavior = [.fullScreenNone]
        window.delegate = self
        let controller = NSHostingController(rootView: MacSettingsHost(
            selection: settingsSelection, pages: composition.pages, navigation: MacSettingsNavigation(windows: self),
            notifications: composition.notifications
        ))
        controller.sizingOptions = []
        controller.sceneBridgingOptions = [.title]
        window.contentViewController = controller
        window.setContentSize(NSSize(width: 820, height: 580))
        window.center()
        return window
    }
}

// MARK: - Session
private extension MacWindows {

    /// Someone signed in, and the windows get their pages, or signed out, and everything of the person goes.
    func shellChanged(to shell: MacShellModel?) {
        guard let shell else {
            settings?.close()
            settingsSelection.page = .profile
            for main in mains { main.content.empty() }
            defaults.removeObject(forKey: Self.key)
            return frontChanged()
        }
        for main in mains { fill(main, shell: shell) }
    }

    func fill(_ main: Main, shell: MacShellModel) {
        main.content.fill(shell: shell)
        follow(main)
    }

    func follow(_ main: Main) {
        guard let model = main.content.model else { return }
        model.openSettings = { [weak self] page in self?.openSettings(page) }
        model.openWindow = { [weak self] model in self?.open(model) }
        model.closeWindow = { [weak window = main.window] in window?.performClose(nil) }
        main.observation = model.objectWillChange
            // The model sends before it changed.
            .receive(on: DispatchQueue.main)
            .sink { [weak self] in MainActor.assumeIsolated { self?.modelChanged() } }
        modelChanged()
    }

    func modelChanged() {
        frontChanged()
        saveSoon()
    }

    /// Follows the pages in front, whose titles name the window and whose commands are in the menu bar.
    func frontChanged() {
        front = []
        for main in mains {
            guard let page = main.content.model?.pageContext else {
                // Nobody is signed in: the page of the person before must not name the window.
                main.window.title = Self.appName
                continue
            }
            page.$title.combineLatest(page.$icon).receive(on: DispatchQueue.main)
                .sink { [weak window = main.window, weak page] _ in
                    MainActor.assumeIsolated {
                        guard let window, let page, window.title != page.displayTitle else { return }
                        window.title = page.displayTitle
                    }
                }
                .store(in: &front)
        }
        for page in active?.frontContexts ?? [] {
            page.$commands.dropFirst().map { _ in }.merge(with: page.$steps.dropFirst().map { _ in })
                .receive(on: DispatchQueue.main)
                .sink { [weak self] _ in MainActor.assumeIsolated { self?.changes.send() } }
                .store(in: &front)
        }
        changes.send()
    }
}

// MARK: - Storing
private extension MacWindows {

    var stored: [MacWindowSnapshot] {
        defaults.data(forKey: Self.key).map(MacWindowSnapshot.windows) ?? []
    }

    func saveSoon() {
        saving?.cancel()
        saving = Task { [weak self] in
            guard (try? await Task.sleep(for: .seconds(1))) != nil else { return }
            self?.save()
        }
    }

    /// Stores the windows, the one in front first. Windows nobody signed in to yet keep what was stored.
    func save() {
        guard !isTerminating, composition.shell != nil else { return }
        let order = NSApp.orderedWindows
        let snapshots = mains
            .sorted { order.firstIndex(of: $0.window) ?? .max < order.firstIndex(of: $1.window) ?? .max }
            .compactMap { main -> MacWindowSnapshot? in
                var snapshot = main.content.model?.snapshot
                snapshot?.frame = main.window.frameDescriptor
                return snapshot
            }
        guard !snapshots.isEmpty else { return }
        defaults.set(MacWindowSnapshot.data(of: snapshots), forKey: Self.key)
    }
}

// MARK: - Notifications and undo
private extension MacWindows {

    /// One of a shared space, about spaces or of an approval opens nothing: this app has no page for it.
    func show(_ target: NotificationTarget) {
        switch target {
        case .event(let id, nil): show(.item(kind: .event, id: id), .peek)
        case .task(let id, nil): show(.item(kind: .task, id: id), .peek)
        case .invitations: show(.invitations, .current)
        case .event, .task, .spaces, .approval: break
        }
    }

    func showUndoRefusal() {
        let alert = NSAlert()
        alert.messageText = String(localized: "undo.failed.title")
        alert.informativeText = String(localized: "undo.failed.message")
        alert.addButton(withTitle: String(localized: "undo.failed.done"))
        if let window = NSApp.keyWindow { alert.beginSheetModal(for: window) } else { alert.runModal() }
    }
}

// MARK: - Protocol conformance
extension MacWindows: MacWorkKeeping {

    var hasWork: Bool { mains.contains { $0.content.model?.losesDraft == true } }

    /// Asks about the draft in the quick create panel of each window; false as soon as one is to stay.
    func finish() async -> Bool {
        for main in mains {
            guard let model = main.content.model, model.losesDraft else { continue }
            if main.window.isMiniaturized { main.window.deminiaturize(nil) }
            main.window.makeKeyAndOrderFront(nil)
            guard await model.letDraftGo() else { return false }
        }
        return true
    }

    func sessionEnded() { mains.forEach { $0.content.model?.keepDraft() } }
}

// MARK: - NSWindowDelegate
extension MacWindows: NSWindowDelegate {

    func windowWillReturnUndoManager(_ window: NSWindow) -> UndoManager? { composition.undo.manager }

    /// The draft in a quick create panel is not dropped with its window without a question.
    func windowShouldClose(_ window: NSWindow) -> Bool {
        let model = mains.first { $0.window === window }?.content.model
        return model?.mayClose { [weak window] in
            // The question is a sheet of the window, which leaves first.
            DispatchQueue.main.async { window?.close() }
        } ?? true
    }

    func windowDidMove(_ notification: Notification) { saveSoon() }

    func windowDidResize(_ notification: Notification) { saveSoon() }

    func windowWillClose(_ notification: Notification) {
        guard let window = notification.object as? NSWindow else { return }
        if window === settings {
            settings = nil
            window.contentViewController = nil
        }
        guard !isTerminating, let index = mains.firstIndex(where: { $0.window === window }) else { return }
        // The last window comes back as it was when the app is opened again.
        if mains.count == 1 { save() }
        let main = mains.remove(at: index)
        // The pages end their work with the window, not when AppKit lets go of it.
        window.contentViewController = nil
        main.content.empty()
        if !mains.isEmpty { saveSoon() }
        frontChanged()
    }
}
