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
    private let windows: MacWindows
    private let composition: MacAppComposition
    private var observations: Set<AnyCancellable> = []
    /// The keys the commands of the page took.
    private var taken: Set<MacShortcut> = []
    private var keys: Any?
    private var shortcuts: MacShortcutsWindow?

    // MARK: - Init
    init(windows: MacWindows, composition: MacAppComposition) {
        self.windows = windows
        self.composition = composition
        super.init()
        // What changed while a menu was open is built once it closes.
        let closed = NotificationCenter.default.publisher(for: NSMenu.didEndTrackingNotification, object: menu)
        windows.changes
            .merge(with: composition.preferences.objectWillChange)
            .merge(with: composition.$shell.compactMap { $0 }.map(\.placeChanges).switchToLatest())
            .merge(with: closed.map { _ in })
            .debounce(for: .milliseconds(30), scheduler: DispatchQueue.main)
            .sink { [weak self] in MainActor.assumeIsolated { self?.build() } }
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
    /// The commands of the pages in front, none while a panel floats over them.
    var commands: [MacCommand] {
        guard let window, !window.isCovered else { return [] }
        return window.frontContexts.flatMap(\.commands)
    }

    func build() {
        // A menu that is open would lose its items under the pointer.
        guard menu.highlightedItem == nil else { return }
        let commands = commands
        taken = Set(commands.filter(\.isEnabled).compactMap(\.shortcut))
        var menus = [application, file(commands), edit(commands), view(commands)]
        let page = commands.filter { $0.menu == .page }
        if !page.isEmpty, let context = window?.pageContext {
            menus.append(submenu(context.destination.kindTitle, items(of: page)))
        }
        menus.append(goMenu)
        let windowMenu = windowMenu
        let help = submenu(String(localized: "menu.help"), [
            item("menu.help.shortcuts", MacShortcut("/", [.command, .shift])) { [weak self] _ in self?.showShortcuts() }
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
    func added(_ commands: [MacCommand], to menu: MacCommand.Menu) -> [NSMenuItem] {
        let items = items(of: commands.filter { $0.menu == menu })
        return items.isEmpty ? [] : [.separator()] + items
    }

    func items(of commands: [MacCommand]) -> [NSMenuItem] {
        var used: Set<MacShortcut> = []
        return commands.map { command in
            let item = MacActionMenuItem(title: command.title) { [weak self] in self?.run(command) }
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

    func file(_ commands: [MacCommand]) -> NSMenu {
        let creations: [NSMenuItem] = [
            (MacCreation.task, MacShortcut("n")), (.event, MacShortcut("e", [.command, .shift])),
            (.project, MacShortcut("p", [.command, .shift])), (.capture, MacShortcut("i", [.command, .shift])),
            (.mail, MacShortcut("m", [.command, .shift]))
        ].map { creation, shortcut in
            anywhere(creation.title, shortcut) { $0.create(creation.what) }
        }
        return submenu(String(localized: "menu.file"), creations + added(commands, to: .file) + [
            .separator(),
            tab("menu.file.newTab", MacShortcut("t")) { $0.newTab() },
            item("menu.file.newWindow", MacShortcut("n", [.command, .shift])) { $0.open() },
            tab("menu.file.reopenTab", MacShortcut("t", [.command, .shift]), isOn: window?.canReopen ?? false) {
                $0.reopenTab()
            },
            .separator(),
            closeTab,
            standard(
                "menu.file.closeWindow", #selector(NSWindow.performClose(_:)), MacShortcut("w", [.command, .shift])
            )
        ])
    }

    /// ⌘W closes the tab, and a window without tabs, as the Settings, itself.
    var closeTab: NSMenuItem {
        item("menu.file.closeTab", MacShortcut("w")) { windows in
            if let model = windows.keyModel {
                model.closeFront()
            } else {
                NSApp.keyWindow?.performClose(nil)
            }
        }
    }

    func edit(_ commands: [MacCommand]) -> NSMenu {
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
            standard("menu.edit.selectAll", #selector(NSText.selectAll(_:)), MacShortcut("a"))
        ] + added(commands, to: .edit) + [.separator(), spelling])
    }

    func view(_ commands: [MacCommand]) -> NSMenu {
        let preferences = composition.preferences
        let isHidden = preferences.isSidebarHidden
        let isSempOpen = window?.isSempOpen ?? false
        return submenu(String(localized: "menu.view"), [
            tab(isHidden ? "menu.view.showSidebar" : "menu.view.hideSidebar", MacShortcut("\\")) { _ in
                preferences.isSidebarHidden.toggle()
            },
            tab(isSempOpen ? "menu.view.hideSemp" : "menu.view.showSemp", MacShortcut("j")) { $0.toggleSemp() }
        ] + added(commands, to: .view) + [
            .separator(),
            item("menu.view.zoomIn", MacShortcut("+"), isOn: preferences.canZoomIn) { _ in preferences.zoomIn() },
            item("menu.view.zoomOut", MacShortcut("-"), isOn: preferences.canZoomOut) { _ in preferences.zoomOut() },
            item("menu.view.zoomReset", MacShortcut("0")) { _ in preferences.zoomReset() },
            .separator(),
            standard(
                "menu.view.fullScreen", #selector(NSWindow.toggleFullScreen(_:)), MacShortcut("f", [.command, .control])
            )
        ])
    }

    var goMenu: NSMenu {
        let places = MacShellPlaces.areas(composition.shell).enumerated().map { index, place in
            let shortcut = index < 9 ? MacShortcut("\(index + 1)", [.command, .control]) : nil
            return anywhere(place.title, shortcut) { $0.open(place.destination) }
        }
        return submenu(String(localized: "menu.go"), [
            tab("menu.go.back", MacShortcut("["), isOn: window?.canGoBack ?? false) { $0.goBack() },
            tab("menu.go.forward", MacShortcut("]"), isOn: window?.canGoForward ?? false) { $0.goForward() },
            tab("menu.go.previousInPeek", MacShortcut("\u{F700}", [.command, .control]), isOn: canStep(-1)) {
                $0.stepPeek(-1)
            },
            tab("menu.go.nextInPeek", MacShortcut("\u{F701}", [.command, .control]), isOn: canStep(1)) {
                $0.stepPeek(1)
            },
            .separator(),
            tab("menu.go.search", MacShortcut("k")) { $0.toggleSearch() },
            anywhere(String(localized: "menu.go.today"), MacShortcut("t", [.command, .control])) {
                $0.open(.journal())
            },
            .separator()
        ] + places)
    }

    func canStep(_ steps: Int) -> Bool { window?.canStepPeek(steps) ?? false }

    var windowMenu: NSMenu {
        submenu(String(localized: "menu.window"), [
            standard("menu.window.minimize", #selector(NSWindow.performMiniaturize(_:)), MacShortcut("m")),
            standard("menu.window.zoom", #selector(NSWindow.performZoom(_:))),
            .separator(),
            tab("menu.window.nextTab", MacShortcut("]", [.command, .shift])) { $0.selectTab(steps: 1) },
            tab("menu.window.previousTab", MacShortcut("[", [.command, .shift])) { $0.selectTab(steps: -1) },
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

    /// An item that needs a window with someone signed in.
    func tab(
        _ title: String.LocalizationValue,
        _ shortcut: MacShortcut? = nil,
        isOn isAvailable: Bool = true,
        action: @escaping @MainActor (MacWindowModel) -> Void
    ) -> NSMenuItem {
        own(String(localized: title), shortcut, isOn: isAvailable, action: action)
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

    func own(
        _ title: String,
        _ shortcut: MacShortcut?,
        isOn isAvailable: Bool = true,
        action: @escaping @MainActor (MacWindowModel) -> Void
    ) -> NSMenuItem {
        let item = MacActionMenuItem(title: title) { [windows] in windows.active.map(action) }
        item.isAvailable = isAvailable && window != nil
        if let shortcut, !taken.contains(shortcut) { item.set(shortcut) }
        return item
    }
}

// MARK: - Running
private extension MacMainMenu {

    /// Runs a command of a page, unless the page is not in front any more or a panel or a sheet took its place. A key
    /// that writes goes to the text the person writes in.
    func run(_ command: MacCommand) {
        guard let command = commands.first(where: { $0.id == command.id }), let main = NSApp.mainWindow, main.attachedSheet == nil else { return }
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

// MARK: - Keys by place
private extension MacMainMenu {

    /// The shortcuts whose characters a Czech or another national keyboard has elsewhere or only with Shift, by the
    /// place of the key: the digits, the brackets, the backslash, plus and minus. ⌃Tab is read here because a menu
    /// item shows only one of the two ways to the next tab.
    func followKeysByPlace() {
        keys = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] event in
            MainActor.assumeIsolated { self?.takes(event) ?? false } ? nil : event
        }
    }

    func takes(_ event: NSEvent) -> Bool {
        guard let model = windows.keyModel, !model.isCovered else { return false }
        let flags = event.modifierFlags.intersection([.command, .shift, .option, .control])
        if event.keyCode == 48, flags == .control || flags == [.control, .shift] {
            model.selectTab(steps: flags.contains(.shift) ? -1 : 1)
            return true
        }
        guard flags == .command || flags == [.command, .shift], let key = Self.places[event.keyCode],
              !taken.contains(MacShortcut(key, flags))
        else { return false }
        return flags == .command ? press(key, model) : pressShifted(key, model)
    }

    static var places: [UInt16: String] {
        [
            18: "1", 19: "2", 20: "3", 21: "4", 23: "5", 22: "6", 26: "7", 28: "8", 25: "9", 29: "0", 33: "[",
            30: "]", 42: "\\", 24: "+", 27: "-"
        ]
    }

    func press(_ key: String, _ model: MacWindowModel) -> Bool {
        let preferences = composition.preferences
        switch key {
        case "[": model.goBack()
        case "]": model.goForward()
        case "\\": preferences.isSidebarHidden.toggle()
        case "+": preferences.zoomIn()
        case "-": preferences.zoomOut()
        case "0": preferences.zoomReset()
        default: Int(key).map(model.selectTab(number:))
        }
        return true
    }

    func pressShifted(_ key: String, _ model: MacWindowModel) -> Bool {
        switch key {
        case "[": model.selectTab(steps: -1)
        case "]": model.selectTab(steps: 1)
        case "+": composition.preferences.zoomIn()
        default: return false
        }
        return true
    }
}

// MARK: - Keys
private extension NSMenuItem {

    func set(_ shortcut: MacShortcut) {
        keyEquivalent = shortcut.key
        keyEquivalentModifierMask = shortcut.modifiers
    }
}
