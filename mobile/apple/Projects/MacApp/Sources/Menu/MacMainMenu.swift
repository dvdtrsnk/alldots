import AppKit
import MacKit

/// The menu bar of the app.
@MainActor
final class MacMainMenu: NSObject {

    // MARK: - Properties
    let menu = NSMenu()
    private let windows: MacWindows

    // MARK: - Init
    init(windows: MacWindows) {
        self.windows = windows
        super.init()
        add(applicationMenu)
        add(fileMenu)
        add(editMenu)
        add(goMenu)
        let window = windowMenu
        add(window)
        NSApp.windowsMenu = window
    }

    private func add(_ submenu: NSMenu) {
        let item = NSMenuItem(title: submenu.title, action: nil, keyEquivalent: "")
        item.submenu = submenu
        menu.addItem(item)
    }
}

// MARK: - Menus
private extension MacMainMenu {

    var applicationMenu: NSMenu {
        let menu = NSMenu(title: "Alldots")
        menu.addItem(own("menu.app.settings", #selector(openSettings), ","))
        menu.addItem(.separator())
        menu.addItem(standard("menu.app.hide", #selector(NSApplication.hide(_:)), "h"))
        menu.addItem(standard("menu.app.quit", #selector(NSApplication.terminate(_:)), "q"))
        return menu
    }

    var fileMenu: NSMenu {
        let menu = NSMenu(title: String(localized: "menu.file"))
        menu.addItem(own("menu.file.newWindow", #selector(newWindow), "N"))
        menu.addItem(standard("menu.file.closeWindow", #selector(NSWindow.performClose(_:)), "w"))
        return menu
    }

    var editMenu: NSMenu {
        let menu = NSMenu(title: String(localized: "menu.edit"))
        menu.addItem(standard("menu.edit.undo", Selector(("undo:")), "z"))
        menu.addItem(standard("menu.edit.redo", Selector(("redo:")), "Z"))
        menu.addItem(.separator())
        menu.addItem(standard("menu.edit.cut", #selector(NSText.cut(_:)), "x"))
        menu.addItem(standard("menu.edit.copy", #selector(NSText.copy(_:)), "c"))
        menu.addItem(standard("menu.edit.paste", #selector(NSText.paste(_:)), "v"))
        menu.addItem(standard("menu.edit.selectAll", #selector(NSText.selectAll(_:)), "a"))
        return menu
    }

    var goMenu: NSMenu {
        let menu = NSMenu(title: String(localized: "menu.go"))
        menu.addItem(own("menu.go.back", #selector(goBack), "["))
        menu.addItem(own("menu.go.forward", #selector(goForward), "]"))
        menu.addItem(.separator())
        menu.addItem(own("menu.go.semp", #selector(toggleSemp), "j"))
        return menu
    }

    var windowMenu: NSMenu {
        let menu = NSMenu(title: String(localized: "menu.window"))
        menu.addItem(standard("menu.window.minimize", #selector(NSWindow.performMiniaturize(_:)), "m"))
        menu.addItem(standard("menu.window.zoom", #selector(NSWindow.performZoom(_:)), ""))
        return menu
    }

    /// An item the responder chain answers.
    func standard(_ title: String.LocalizationValue, _ action: Selector, _ key: String) -> NSMenuItem {
        NSMenuItem(title: String(localized: title), action: action, keyEquivalent: key)
    }

    /// An item this object answers.
    func own(_ title: String.LocalizationValue, _ action: Selector, _ key: String) -> NSMenuItem {
        let item = standard(title, action, key)
        item.target = self
        return item
    }
}

// MARK: - Actions
extension MacMainMenu: NSMenuItemValidation {

    @objc
    private func openSettings() { windows.openSettings(.profile) }

    @objc
    private func newWindow() { windows.open() }

    @objc
    private func goBack() { windows.active?.goBack() }

    @objc
    private func goForward() { windows.active?.goForward() }

    @objc
    private func toggleSemp() { windows.active?.toggleSemp() }

    func validateMenuItem(_ item: NSMenuItem) -> Bool {
        switch item.action {
        case #selector(goBack): windows.active?.canGoBack ?? false
        case #selector(goForward): windows.active?.canGoForward ?? false
        case #selector(toggleSemp): windows.active != nil
        default: true
        }
    }
}
