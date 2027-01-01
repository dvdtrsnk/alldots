import Foundation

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
