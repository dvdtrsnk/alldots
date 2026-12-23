import AppKit

/// Something to do with one tab. The context menu of the tab, the menu bar and VoiceOver offer the same.
@MainActor
public struct MacTabCommand: Identifiable {

    public enum Kind: CaseIterable, Sendable { case close, closeOthers, closeRight, duplicate, pin, toNewWindow }

    // MARK: - Properties
    public let id: Kind
    let title: String
    let isEnabled: Bool
    let run: @MainActor () -> Void

    // MARK: - Menu
    /// The menu of `commands`, those that close tabs apart from the others.
    public static func menu(_ commands: [MacTabCommand], title: String = "") -> NSMenu {
        let menu = NSMenu(title: title)
        for command in commands {
            if command.id == .duplicate { menu.addItem(.separator()) }
            let item = MacActionMenuItem(title: command.title, action: command.run)
            item.isAvailable = command.isEnabled
            menu.addItem(item)
        }
        return menu
    }
}

// MARK: - Commands
extension MacWindowModel {

    /// The commands of the tab in front.
    public var activeTabCommands: [MacTabCommand] { commands(ofTab: activeTabId) }

    func commands(ofTab id: UUID) -> [MacTabCommand] {
        guard let index = tabs.firstIndex(where: { $0.id == id }) else { return [] }
        return MacTabCommand.Kind.allCases.map { kind in
            switch kind {
            case .close: command(kind, "tab.close") { $0.close(id) }
            case .closeOthers:
                command(kind, "tab.closeOthers", isEnabled: tabs.contains { $0.id != id && !$0.isPinned }) {
                    $0.closeOthers(id)
                }
            case .closeRight:
                command(kind, "tab.closeRight", isEnabled: tabs[(index + 1)...].contains { !$0.isPinned }) {
                    $0.closeToTheRight(of: id)
                }
            case .duplicate: command(kind, "tab.duplicate") { $0.duplicate(id) }
            case .pin: command(kind, tabs[index].isPinned ? "tab.unpin" : "tab.pin") { $0.togglePin(id) }
            case .toNewWindow:
                command(kind, "tab.toNewWindow", isEnabled: tabs.count > 1) { $0.moveToNewWindow(id) }
            }
        }
    }

    private func command(
        _ kind: MacTabCommand.Kind,
        _ title: String.LocalizationValue,
        isEnabled: Bool = true,
        run: @escaping @MainActor (MacWindowModel) -> Void
    ) -> MacTabCommand {
        MacTabCommand(id: kind, title: String(localized: title, bundle: .module), isEnabled: isEnabled) { [weak self] in
            if let self { run(self) }
        }
    }
}
