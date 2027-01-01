import AppKit
import Combine
import MacKit
import MacShell

/// The menu bar of the app. It is made anew when the window in front, its page or the commands the page offers
/// change, so every item says and does what is right for what the person sees. A command of the page wins over an item
/// of the app with the same keys.
@MainActor
final class MacMainMenu: NSObject {

    // MARK: - Properties
    let menu = NSMenu()
    let windows: MacWindows
    let composition: MacAppComposition
    private var observations: Set<AnyCancellable> = []
    /// The keys the commands of the page took.
    private(set) var taken: Set<MacShortcut> = []
    var keys: Any?
    /// The keys of the app's commands, which the person can change.
    let store: MacShortcutStore
    private var shortcuts: MacShortcutsWindow?
    private lazy var turn = MacMenuTurn(menu: menu) { [weak self] in self?.build() }

    // MARK: - Init
    init(windows: MacWindows, composition: MacAppComposition, store: MacShortcutStore = .shared) {
        self.windows = windows
        self.composition = composition
        self.store = store
        super.init()
        windows.changes
            .merge(with: composition.preferences.objectWillChange)
            .merge(with: store.objectWillChange)
            .merge(with: composition.$shell.compactMap { $0 }.map(\.placeChanges).switchToLatest())
            .debounce(for: .milliseconds(30), scheduler: DispatchQueue.main)
            .sink { [weak self] in MainActor.assumeIsolated { self?.turn.request() } }
            .store(in: &observations)
        build()
        followKeysByPlace()
    }

    var dockMenu: NSMenu {
        let menu = NSMenu()
        if isSignedIn {
            for creation in [MacCreation.task, .event, .capture] {
                menu.addItem(MacActionMenuItem(title: creation.title) { [weak self] in
                    self?.windows.inFront { $0.create(creation.what) }
                })
            }
            menu.addItem(.separator())
        }
        menu.addItem(item("menu.file.newWindow") { $0.open() })
        return menu
    }
}

// MARK: - Building
private extension MacMainMenu {

    var window: MacWindowModel? { windows.active }
    /// Whether someone is signed in, so that there is a window to act on or one can be opened.
    var isSignedIn: Bool { composition.shell != nil }
    typealias PageCommand = (page: MacPageContext, command: MacCommand)

    /// The commands of the pages in front, none while a panel floats over them.
    var commands: [PageCommand] {
        guard let window, !window.isCovered else { return [] }
        return window.frontContexts.flatMap { page in page.commands.map { (page, $0) } }
    }

    func build() {
        let commands = commands
        taken = Set(commands.map(\.command).filter(\.isEnabled).compactMap(\.shortcut))
        var menus = [application, file(commands), edit(commands), view(commands), layoutMenu]
        let page = commands.filter { $0.command.menu == .page }
        if !page.isEmpty, let context = window?.pageContext {
            menus.append(submenu(context.destination.kindTitle, items(of: page)))
        }
        menus.append(goMenu)
        let windowMenu = windowMenu
        let help = submenu(String(localized: "menu.help"), [
            item("menu.help.shortcuts", MacShortcut("/", [.command, .shift])) { [weak self] _ in
                self?.showShortcuts()
            }
        ])
        menus += [windowMenu, help]
        menu.items = menus.map { submenu in
            let item = NSMenuItem(title: submenu.title, action: nil, keyEquivalent: "")
            item.submenu = submenu
            return item
        }
        NSApp.windowsMenu = windowMenu
        NSApp.helpMenu = help
    }

    func submenu(_ title: String, _ items: [NSMenuItem]) -> NSMenu {
        let menu = NSMenu(title: title)
        menu.autoenablesItems = true
        items.forEach(menu.addItem)
        return menu
    }

    /// The commands of the page for `menu`, after a separator.
    func added(_ commands: [PageCommand], to menu: MacCommand.Menu) -> [NSMenuItem] {
        let items = items(of: commands.filter { $0.command.menu == menu })
        return items.isEmpty ? [] : [.separator()] + items
    }

    func items(of commands: [PageCommand]) -> [NSMenuItem] {
        var used: Set<MacShortcut> = []
        return commands.map { page, command in
            let item = MacActionMenuItem(title: command.title) { [weak self, weak page] in
                if let page { self?.run(command.id, of: page) }
            }
            item.isAvailable = command.isEnabled
            item.state = command.isOn ? .on : .off
            item.image = command.symbol.flatMap { NSImage(systemSymbolName: $0, accessibilityDescription: nil) }
            // Two pages in front may offer the same keys; the first one has them.
            if let shortcut = command.shortcut, used.insert(shortcut).inserted { item.set(shortcut) }
            return item
        }
    }
}

// MARK: - Menus
private extension MacMainMenu {

    var application: NSMenu {
        let services = NSMenuItem(title: String(localized: "menu.app.services"), action: nil, keyEquivalent: "")
        let servicesMenu = NSMenu()
        services.submenu = servicesMenu
        NSApp.servicesMenu = servicesMenu
        return submenu("Alldots", [
            item("menu.app.about") { $0.openSettings(.about) },
            .separator(),
            item("menu.app.settings", MacShortcut(","), isOn: isSignedIn) { $0.openSettings(.profile) },
            .separator(),
            services,
            .separator(),
            standard("menu.app.hide", #selector(NSApplication.hide(_:)), MacShortcut("h")),
            standard(
                "menu.app.hideOthers", #selector(NSApplication.hideOtherApplications(_:)),
                MacShortcut("h", [.command, .option])
            ),
            standard("menu.app.showAll", #selector(NSApplication.unhideAllApplications(_:))),
            .separator(),
            standard("menu.app.quit", #selector(NSApplication.terminate(_:)), MacShortcut("q"))
        ])
    }

    func file(_ commands: [PageCommand]) -> NSMenu {
        let creations: [NSMenuItem] = [
            (MacCreation.task, MacAppAction.newTask), (.event, .newEvent), (.project, .newProject),
            (.capture, .newCapture), (.mail, .newMessage)
        ].map { creation, action in
            anywhere(creation.title, store.shortcut(action)) { $0.create(creation.what) }
        }
        return submenu(String(localized: "menu.file"), creations + added(commands, to: .file) + [
            .separator(),
            app("menu.file.newTab", .newTab),
            app("menu.layout.newWorkspace", .newWorkspace),
            item("menu.file.newWindow", store.shortcut(.newWindow)) { $0.open() },
            app("menu.file.reopenTab", .reopenTab, isOn: window?.canReopen ?? false),
            .separator(),
            closeTab,
            app("menu.layout.closeWorkspace", .closeWorkspace),
            standard("menu.file.closeWindow", #selector(NSWindow.performClose(_:)), store.shortcut(.closeWindow))
        ])
    }

    /// ⌘W closes the tab, and a window without tabs, as the Settings, itself.
    var closeTab: NSMenuItem {
        item("menu.file.closeTab", store.shortcut(.closeTab)) { windows in
            if let model = windows.keyModel {
                model.closeFront()
            } else {
                NSApp.keyWindow?.performClose(nil)
            }
        }
    }

    /// The workspaces of the upper row of tabs and the panes side by side in the one in front.
    var layoutMenu: NSMenu {
        let isSplit = window?.isSplit ?? false
        let hasSeveral = (window?.workspaceCount ?? 0) > 1
        return submenu(String(localized: "menu.layout"), [
            app("menu.layout.newWorkspace", .newWorkspace),
            app("menu.layout.closeWorkspace", .closeWorkspace),
            app("menu.layout.nextWorkspace", .nextWorkspace, isOn: hasSeveral),
            app("menu.layout.previousWorkspace", .previousWorkspace, isOn: hasSeveral),
            .separator(),
            app("menu.layout.addSplit", .addSplit, isOn: window?.canSplit ?? false),
            app("menu.layout.closeSplit", .closeSplit, isOn: isSplit),
            app("menu.layout.nextSplit", .nextSplit, isOn: isSplit),
            app("menu.layout.previousSplit", .previousSplit, isOn: isSplit),
            app("menu.layout.moveTabRight", .moveTabRight),
            app("menu.layout.moveTabLeft", .moveTabLeft, isOn: isSplit),
            .separator(),
            app("menu.layout.growSplit", .growSplit, isOn: isSplit),
            app("menu.layout.shrinkSplit", .shrinkSplit, isOn: isSplit),
            app("menu.layout.equalizeSplits", .equalizeSplits, isOn: isSplit)
        ])
    }

    func edit(_ commands: [PageCommand]) -> NSMenu {
        let find = submenu(String(localized: "menu.edit.spelling"), [
            standard("menu.edit.showSpelling", #selector(NSText.showGuessPanel(_:)), MacShortcut(":")),
            standard("menu.edit.checkSpelling", #selector(NSText.checkSpelling(_:)), MacShortcut(";")),
            standard("menu.edit.spellWhileTyping", #selector(NSTextView.toggleContinuousSpellChecking(_:)))
        ])
        let spelling = NSMenuItem(title: find.title, action: nil, keyEquivalent: "")
        spelling.submenu = find
        return submenu(String(localized: "menu.edit"), [
            standard("menu.edit.undo", Selector(("undo:")), MacShortcut("z")),
            standard("menu.edit.redo", Selector(("redo:")), MacShortcut("z", [.command, .shift])),
            .separator(),
            standard("menu.edit.cut", #selector(NSText.cut(_:)), MacShortcut("x")),
            standard("menu.edit.copy", #selector(NSText.copy(_:)), MacShortcut("c")),
            standard("menu.edit.paste", #selector(NSText.paste(_:)), MacShortcut("v")),
            standard(
                "menu.edit.pastePlain", #selector(NSTextView.pasteAsPlainText(_:)),
                MacShortcut("v", [.command, .option, .shift])
            ),
            standard("menu.edit.delete", #selector(NSText.delete(_:))),
            standard("menu.edit.selectAll", #selector(NSText.selectAll(_:)), MacShortcut("a")),
            .separator(),
            app("menu.edit.find", .find),
            app("menu.edit.findNext", .findNext),
            app("menu.edit.findPrevious", .findPrevious)
        ] + added(commands, to: .edit) + [.separator(), spelling])
    }

    func view(_ commands: [PageCommand]) -> NSMenu {
        let preferences = composition.preferences
        let isHidden = preferences.isSidebarHidden
        let isSempOpen = window?.isSempOpen ?? false
        return submenu(String(localized: "menu.view"), [
            app(isHidden ? "menu.view.showSidebar" : "menu.view.hideSidebar", .toggleSidebar),
            app(isSempOpen ? "menu.view.hideSemp" : "menu.view.showSemp", .toggleSemp)
        ] + added(commands, to: .view) + [
            .separator(),
            item("menu.view.zoomIn", store.shortcut(.zoomIn), isOn: preferences.canZoomIn) { _ in
                preferences.zoomIn()
            },
            item("menu.view.zoomOut", store.shortcut(.zoomOut), isOn: preferences.canZoomOut) { _ in
                preferences.zoomOut()
            },
            item("menu.view.zoomReset", store.shortcut(.zoomReset)) { _ in preferences.zoomReset() },
            .separator(),
            standard(
                "menu.view.fullScreen", #selector(NSWindow.toggleFullScreen(_:)), MacShortcut("f", [.command, .control])
            )
        ])
    }

    var goMenu: NSMenu {
        let places = MacShellPlaces.areas(composition.shell).enumerated().map { index, place in
            let shortcut = index < 9 ? store.shortcut(.area(index + 1)) : nil
            return anywhere(place.title, shortcut) { $0.open(place.destination) }
        }
        return submenu(String(localized: "menu.go"), [
            app("menu.go.back", .back, isOn: window?.canGoBack ?? false),
            app("menu.go.forward", .forward, isOn: window?.canGoForward ?? false),
            app("menu.go.previousInPeek", .previousInPeek, isOn: canStep(-1)),
            app("menu.go.nextInPeek", .nextInPeek, isOn: canStep(1)),
            .separator(),
            app("menu.go.search", .search),
            anywhere(String(localized: "menu.go.today"), store.shortcut(.today)) {
                $0.open(.journal())
            },
            .separator()
        ] + places)
    }

    func canStep(_ steps: Int) -> Bool { window?.canStepPeek(steps) ?? false }

    /// What the context menu of a tab offers, for the tab in front.
    var tabCommands: NSMenuItem {
        let title = String(localized: "menu.window.tab")
        let item = NSMenuItem(title: title, action: nil, keyEquivalent: "")
        item.submenu = MacTabCommand.menu(window?.activeTabCommands ?? [], title: title)
        return item
    }

    var windowMenu: NSMenu {
        submenu(String(localized: "menu.window"), [
            standard("menu.window.minimize", #selector(NSWindow.performMiniaturize(_:)), MacShortcut("m")),
            standard("menu.window.zoom", #selector(NSWindow.performZoom(_:))),
            .separator(),
            app("menu.window.nextTab", .nextTab),
            app("menu.window.previousTab", .previousTab),
            app("menu.window.pinTab", .pinTab),
            tabCommands,
            .separator(),
            standard("menu.window.front", #selector(NSApplication.arrangeInFront(_:)))
        ])
    }
}

// MARK: - Items
private extension MacMainMenu {

    /// An item the responder chain answers.
    func standard(_ title: String.LocalizationValue, _ action: Selector, _ shortcut: MacShortcut? = nil) -> NSMenuItem {
        let item = NSMenuItem(title: String(localized: title), action: action, keyEquivalent: "")
        if let shortcut { item.set(shortcut) }
        return item
    }

    /// An item of the app; it loses its keys to a command of the page that has the same.
    func item(
        _ title: String.LocalizationValue,
        _ shortcut: MacShortcut? = nil,
        isOn isAvailable: Bool = true,
        action: @escaping @MainActor (MacWindows) -> Void
    ) -> NSMenuItem {
        let item = MacActionMenuItem(title: String(localized: title)) { [windows] in action(windows) }
        item.isAvailable = isAvailable
        if let shortcut, !taken.contains(shortcut) { item.set(shortcut) }
        return item
    }

    /// An item of a command of the app that needs a window with someone signed in, with the keys the person gave it.
    func app(_ title: String.LocalizationValue, _ action: MacAppAction, isOn isAvailable: Bool = true) -> NSMenuItem {
        item(title, store.shortcut(action), isOn: isAvailable && window != nil) { [weak self] windows in
            if let model = windows.active { self?.perform(action, on: model) }
        }
    }

    /// An item that needs someone signed in; without a main window in front it brings one there.
    func anywhere(
        _ title: String,
        _ shortcut: MacShortcut?,
        action: @escaping @MainActor (MacWindowModel) -> Void
    ) -> NSMenuItem {
        let item = MacActionMenuItem(title: title) { [windows] in windows.inFront(action) }
        item.isAvailable = isSignedIn
        if let shortcut, !taken.contains(shortcut) { item.set(shortcut) }
        return item
    }
}

// MARK: - Running
private extension MacMainMenu {

    /// Runs the command `id` of `page` while the page is in front with nothing over it. A key that writes goes to the
    /// text the person writes in.
    func run(_ id: String, of page: MacPageContext) {
        guard let command = window?.command(id, of: page), let main = NSApp.mainWindow,
              main.attachedSheet == nil else { return }
        if let event = NSApp.currentEvent, let text = MacTextKeys.text(taking: command.shortcut, in: NSApp.keyWindow),
           event.type == .keyDown {
            return text.interpretKeyEvents([event])
        }
        command.action()
    }

    func showShortcuts() {
        let window = shortcuts ?? MacShortcutsWindow()
        shortcuts = window
        window.show(menu)
    }
}

// MARK: - Keys
private extension NSMenuItem {

    func set(_ shortcut: MacShortcut) {
        keyEquivalent = shortcut.key
        keyEquivalentModifierMask = shortcut.modifiers
    }
}
