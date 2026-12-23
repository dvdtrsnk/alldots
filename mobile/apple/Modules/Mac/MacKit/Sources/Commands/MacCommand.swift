import AppKit
import SwiftUI

/// A command of a page in the menu bar: "Reply ⌘R" while a conversation is in front. The shell shows the commands of
/// the page that is active in the key window, so a shortcut never reaches a page behind another tab. A page declares
/// its shortcuts here and not with `.keyboardShortcut`; single keys without a modifier go through `.onMacKeyDown`.
public struct MacCommand: Identifiable {

    // MARK: - Menu
    /// The menu the command is in. `.page` is a menu of the page's own, between View and Go, named by the page's title.
    public enum Menu: Hashable, Sendable {

        case file, edit, view, page
    }

    // MARK: - Properties
    public let id: String
    public let title: String
    public let symbol: String?
    public let menu: Menu
    public let shortcut: MacShortcut?
    public let isEnabled: Bool
    /// Shows a check mark, for a command that switches something or picks one of several views.
    public let isOn: Bool
    public let action: @MainActor () -> Void

    // MARK: - Init
    public init(
        _ id: String,
        title: String,
        symbol: String? = nil,
        menu: Menu = .page,
        shortcut: MacShortcut? = nil,
        isEnabled: Bool = true,
        isOn: Bool = false,
        action: @escaping @MainActor () -> Void
    ) {
        self.id = id
        self.title = title
        self.symbol = symbol
        self.menu = menu
        self.shortcut = shortcut
        self.isEnabled = isEnabled
        self.isOn = isOn
        self.action = action
    }
}

// MARK: - Face
extension MacCommand {

    /// What the menu and the search show of a command; two commands with one face are the same item.
    struct Face: Equatable {

        let id: String
        let title: String
        let symbol: String?
        let menu: Menu
        let shortcut: MacShortcut?
        let isEnabled: Bool
        let isOn: Bool
    }

    var face: Face {
        Face(
            id: id, title: title, symbol: symbol, menu: menu, shortcut: shortcut, isEnabled: isEnabled, isOn: isOn
        )
    }
}

/// The keys of a menu command, as `NSMenuItem` takes them: `MacShortcut("r", [.command])`.
public struct MacShortcut: Hashable, Sendable {

    // MARK: - Properties
    public let key: String
    private let flags: UInt
    public var modifiers: NSEvent.ModifierFlags { NSEvent.ModifierFlags(rawValue: flags) }

    // MARK: - Init
    public init(_ key: String, _ modifiers: NSEvent.ModifierFlags = .command) {
        self.key = key
        flags = modifiers.rawValue
    }

    // MARK: - Keys
    public static let delete = "\u{8}"
    public static let `return` = "\r"
    public static let tab = "\t"
    public static let leftArrow = "\u{F702}"
    public static let rightArrow = "\u{F703}"
    public static let upArrow = "\u{F700}"
    public static let downArrow = "\u{F701}"
}

// MARK: - Modifier
extension View {

    /// Puts `commands` into the menu bar while this page is in front. Their actions run against the page's current
    /// state objects and `@State`; what else an action reads (a `let` of the view) belongs into the command's `id` or
    /// title, because a command that looks the same in the menu is not replaced.
    public func macCommands(_ commands: [MacCommand]) -> some View {
        modifier(MacCommandsModifier(commands: commands))
    }
}

private struct MacCommandsModifier: ViewModifier {

    let commands: [MacCommand]
    @Environment(\.macPageContext)
    private var context
    @State private var owner = UUID()

    func body(content: Content) -> some View {
        content
            .onChange(of: commands.map(\.face)) { context?.setCommands(commands, owner: owner) }
            .onAppear { context?.setCommands(commands, owner: owner) }
            .onDisappear { context?.removeCommands(owner: owner) }
    }
}

// MARK: - Display
extension MacShortcut {

    /// The keys as a menu writes them: `⇧⌘N`.
    public var display: String {
        let symbols: [(NSEvent.ModifierFlags, String)] = [
            (.control, "⌃"), (.option, "⌥"), (.shift, "⇧"), (.command, "⌘")
        ]
        let special = [
            Self.delete: "⌫", Self.return: "⏎", Self.tab: "⇥", Self.leftArrow: "←", Self.rightArrow: "→",
            Self.upArrow: "↑", Self.downArrow: "↓"
        ]
        let held = symbols.filter { modifiers.contains($0.0) }.map(\.1).joined()
        return held + (special[key] ?? key.uppercased())
    }
}
