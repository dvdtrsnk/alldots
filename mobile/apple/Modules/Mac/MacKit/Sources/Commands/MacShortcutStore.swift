import AppKit
import Combine
import Foundation

/// A command of the app whose keys the person can change in the settings. The commands of single pages are not among
/// them.
public enum MacAppAction: Hashable, Sendable {

    case newTab, reopenTab, closeTab, newWorkspace, closeWorkspace, newWindow, closeWindow
    case newTask, newEvent, newProject, newCapture, newMessage
    case find, findNext, findPrevious
    case toggleSidebar, toggleSemp, zoomIn, zoomOut, zoomReset
    case nextTab, previousTab, pinTab, tab(Int)
    case nextWorkspace, previousWorkspace, workspace(Int)
    case addSplit, closeSplit, nextSplit, previousSplit, split(Int)
    case moveTabLeft, moveTabRight, growSplit, shrinkSplit, equalizeSplits
    case back, forward, previousInPeek, nextInPeek, search, today, area(Int)

    // MARK: - Section
    public enum Section: CaseIterable, Sendable { case tabs, workspaces, splits, navigation, creating, view }

    // MARK: - Lists
    public static let tabNumbers = 1...9
    public static let workspaceNumbers = 1...9
    public static let splitNumbers = 1...4
    public static let areaNumbers = 1...9

    /// Every action, in the order the settings list them.
    public static var all: [MacAppAction] { Section.allCases.flatMap(actions(in:)) }

    public static func actions(in section: Section) -> [MacAppAction] {
        switch section {
        case .tabs:
            [.newTab, .closeTab, .reopenTab, .nextTab, .previousTab, .pinTab] + tabNumbers.map { .tab($0) }
        case .workspaces:
            [.newWorkspace, .closeWorkspace, .nextWorkspace, .previousWorkspace]
                + workspaceNumbers.map { .workspace($0) }
        case .splits:
            [.addSplit, .closeSplit, .nextSplit, .previousSplit, .moveTabLeft, .moveTabRight, .growSplit,
             .shrinkSplit, .equalizeSplits] + splitNumbers.map { .split($0) }
        case .navigation:
            [.back, .forward, .search, .today, .previousInPeek, .nextInPeek, .find, .findNext, .findPrevious]
                + areaNumbers.map { .area($0) }
        case .creating:
            [.newTask, .newEvent, .newProject, .newCapture, .newMessage]
        case .view:
            [.toggleSidebar, .toggleSemp, .zoomIn, .zoomOut, .zoomReset, .newWindow, .closeWindow]
        }
    }

    /// Whether the action is one of a numbered row, such as "Tab 3".
    public var isNumbered: Bool {
        switch self {
        case .tab, .workspace, .split, .area: true
        default: false
        }
    }

    /// The name the keys are stored under.
    public var key: String {
        switch self {
        case .tab(let number): "tab\(number)"
        case .workspace(let number): "workspace\(number)"
        case .split(let number): "split\(number)"
        case .area(let number): "area\(number)"
        default: String(describing: self)
        }
    }

    // MARK: - Default
    /// The keys until the person chooses others, mostly those of the Arc browser. Nil for a command without keys.
    public var defaultShortcut: MacShortcut? {
        let command: NSEvent.ModifierFlags = .command
        let shifted: NSEvent.ModifierFlags = [.command, .shift]
        let optioned: NSEvent.ModifierFlags = [.command, .option]
        let split: NSEvent.ModifierFlags = [.control, .shift]
        let moved: NSEvent.ModifierFlags = [.control, .option, .command]
        return switch self {
        case .newTab: MacShortcut("t", command)
        case .reopenTab: MacShortcut("t", shifted)
        case .closeTab: MacShortcut("w", command)
        case .newWorkspace: MacShortcut("n", optioned)
        case .closeWorkspace: MacShortcut("w", optioned)
        case .newWindow: MacShortcut("n", shifted)
        case .closeWindow: MacShortcut("w", shifted)
        case .newTask: MacShortcut("n", command)
        case .newEvent: MacShortcut("e", shifted)
        case .newProject: MacShortcut("p", shifted)
        case .newCapture: MacShortcut("i", shifted)
        case .newMessage: MacShortcut("m", shifted)
        case .find: MacShortcut("f", command)
        case .findNext: MacShortcut("g", command)
        case .findPrevious: MacShortcut("g", shifted)
        case .toggleSidebar: MacShortcut("\\", command)
        case .toggleSemp: MacShortcut("j", command)
        case .zoomIn: MacShortcut("+", command)
        case .zoomOut: MacShortcut("-", command)
        case .zoomReset: MacShortcut("0", command)
        case .nextTab: MacShortcut(MacShortcut.downArrow, optioned)
        case .previousTab: MacShortcut(MacShortcut.upArrow, optioned)
        case .pinTab: MacShortcut("d", command)
        case .tab(let number): MacShortcut("\(number)", command)
        case .nextWorkspace: MacShortcut(MacShortcut.rightArrow, optioned)
        case .previousWorkspace: MacShortcut(MacShortcut.leftArrow, optioned)
        case .workspace(let number): MacShortcut("\(number)", .control)
        case .addSplit: MacShortcut("+", split)
        case .closeSplit: MacShortcut("-", split)
        case .nextSplit: MacShortcut("]", split)
        case .previousSplit: MacShortcut("[", split)
        case .split(let number): MacShortcut("\(number)", split)
        case .moveTabLeft: MacShortcut(MacShortcut.leftArrow, moved)
        case .moveTabRight: MacShortcut(MacShortcut.rightArrow, moved)
        case .growSplit: MacShortcut("+", moved)
        case .shrinkSplit: MacShortcut("-", moved)
        case .equalizeSplits: MacShortcut("0", moved)
        case .back: MacShortcut("[", command)
        case .forward: MacShortcut("]", command)
        case .previousInPeek: MacShortcut(MacShortcut.upArrow, [.command, .control])
        case .nextInPeek: MacShortcut(MacShortcut.downArrow, [.command, .control])
        case .search: MacShortcut("k", command)
        case .today: MacShortcut("t", [.command, .control])
        case .area(let number): MacShortcut("\(number)", [.command, .control])
        }
    }
}

/// The keys of the app's commands: the defaults with what the person changed on this Mac.
@MainActor
public final class MacShortcutStore: ObservableObject {

    public static let shared = MacShortcutStore(defaults: .standard)

    // MARK: - Stored
    /// What the person chose for one action; `key` is nil when they took the keys away.
    private struct Choice: Codable, Equatable {

        let key: String?
        let modifiers: UInt
    }

    private static let storageKey = "macShortcuts"

    // MARK: - Properties
    @Published private var choices: [String: Choice]
    private let defaults: UserDefaults

    public init(defaults: UserDefaults) {
        self.defaults = defaults
        choices = defaults.data(forKey: Self.storageKey)
            .flatMap { try? JSONDecoder().decode([String: Choice].self, from: $0) } ?? [:]
    }

    // MARK: - Reading
    public func shortcut(_ action: MacAppAction) -> MacShortcut? {
        guard let choice = choices[action.key] else { return action.defaultShortcut }
        return choice.key.map { MacShortcut($0, NSEvent.ModifierFlags(rawValue: choice.modifiers)) }
    }

    /// The action `shortcut` belongs to.
    public func action(for shortcut: MacShortcut) -> MacAppAction? {
        MacAppAction.all.first { self.shortcut($0) == shortcut }
    }

    public func isChanged(_ action: MacAppAction) -> Bool { choices[action.key] != nil }

    public var hasChanges: Bool { !choices.isEmpty }

    /// Whether the system or the text editing needs these keys, or they would be typed into a text.
    public static func isReserved(_ shortcut: MacShortcut) -> Bool {
        let modifiers = shortcut.modifiers.intersection([.command, .shift, .option, .control])
        // Without ⌘ or ⌃ a key writes a character.
        guard !modifiers.isDisjoint(with: [.command, .control]) else { return true }
        let system = ["q", "h", "c", "v", "x", "z", "a", ","]
        return (modifiers == .command && system.contains(shortcut.key))
            || (modifiers == [.command, .shift] && shortcut.key == "z")
    }

    // MARK: - Writing
    /// Gives `action` the keys, or none. The keys are taken from whichever action had them.
    public func set(_ shortcut: MacShortcut?, for action: MacAppAction) {
        var choices = choices
        if let shortcut {
            guard !Self.isReserved(shortcut) else { return }
            for other in MacAppAction.all where other != action && self.shortcut(other) == shortcut {
                choices[other.key] = Choice(key: nil, modifiers: 0)
            }
        }
        let isDefault = shortcut == action.defaultShortcut
        let chosen = Choice(key: shortcut?.key, modifiers: shortcut?.modifiers.rawValue ?? 0)
        choices[action.key] = isDefault ? nil : chosen
        store(choices)
    }

    /// Puts the default back, taking the keys from whichever action has them meanwhile.
    public func reset(_ action: MacAppAction) { set(action.defaultShortcut, for: action) }

    public func resetAll() { store([:]) }

    private func store(_ choices: [String: Choice]) {
        self.choices = choices
        defaults.set(try? JSONEncoder().encode(choices), forKey: Self.storageKey)
    }
}

// MARK: - Events
extension MacShortcut {

    /// The keys whose characters a Czech or another national keyboard has elsewhere or only with Shift, by the place of
    /// the key: the digits, the brackets, the backslash, plus and minus.
    private static let places: [UInt16: String] = [
        18: "1", 19: "2", 20: "3", 21: "4", 23: "5", 22: "6", 26: "7", 28: "8", 25: "9", 29: "0", 33: "[",
        30: "]", 42: "\\", 24: "+", 27: "-"
    ]

    private static let arrows: [UInt16: String] = [
        123: leftArrow, 124: rightArrow, 125: downArrow, 126: upArrow
    ]

    /// Whether the key is read by its place, so that a menu item alone would not catch it on every keyboard.
    public static func isReadByPlace(_ event: NSEvent) -> Bool { places[event.keyCode] != nil }

    /// What was pressed, as the shortcuts name it; nil for a key that cannot be one.
    public init?(event: NSEvent) {
        let flags = event.modifierFlags.intersection([.command, .shift, .option, .control])
        if let key = Self.places[event.keyCode] ?? Self.arrows[event.keyCode] {
            self.init(key, flags)
            return
        }
        switch event.keyCode {
        case 36, 76: self.init(Self.return, flags)
        case 48: self.init(Self.tab, flags)
        case 51: self.init(Self.delete, flags)
        default:
            guard let typed = event.charactersIgnoringModifiers?.lowercased(), typed.count == 1,
                  typed.unicodeScalars.allSatisfy({ $0.value > 32 && !(0xF700...0xF8FF).contains($0.value) })
            else { return nil }
            self.init(typed, flags)
        }
    }
}
