import Foundation

/// Which mode the Vim mode is in over a text.
public enum MacVimMode: Equatable, Sendable {

    case normal, insert, replace, visual, visualLine

    public var isVisual: Bool { self == .visual || self == .visualLine }
    public var isTyping: Bool { self == .insert || self == .replace }
}

/// A way out of a text or across the screen.
public enum MacVimDirection: Equatable, Sendable {

    // swiftlint:disable:next identifier_name
    case up, down, left, right
}

/// What became of a key.
public enum MacVimOutcome: Equatable, Sendable {

    case handled
    /// The text view takes the key itself.
    case passThrough
    /// The cursor leaves the text: upward or downward past its first or last line, or with Escape.
    case leave(MacVimDirection?)
}

/// What outlives one text: the registers, the macros and what was searched last.
@MainActor
public final class MacVimMemory {

    public static let shared = MacVimMemory()

    var registers: [Character: MacVimRegister] = [:]
    var macros: [Character: [MacVimKey]] = [:]
    var lastMacro: Character?
    var lastSearch: (pattern: String, forward: Bool)?
    var lastFind: MacVimText.Find?
    var lastChange: (command: MacVimCommand, inserted: String)?
    var lastVisual: (anchor: Int, head: Int, linewise: Bool)?
    /// The system's clipboard is the unnamed register, so that yanked text pastes into other apps and back.
    var clipboard: (() -> MacVimRegister?)?
    var setClipboard: ((MacVimRegister) -> Void)?

    public init() {}
}
