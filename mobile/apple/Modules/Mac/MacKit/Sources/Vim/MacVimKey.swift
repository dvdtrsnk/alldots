import AppKit

/// A key as the Vim mode reads it: the character the keyboard layout typed, or a named key.
public struct MacVimKey: Equatable, Sendable {

    // MARK: - Code
    public enum Code: Equatable, Sendable {

        case character(Character)
        // swiftlint:disable:next identifier_name
        case escape, `return`, backspace, deleteForward, tab, space, up, down, left, right, home, end, pageUp, pageDown
    }

    // MARK: - Properties
    public let code: Code
    public let isControl: Bool
    public let isShift: Bool

    public var character: Character? {
        guard case .character(let character) = code, !isControl else { return nil }
        return character
    }

    // MARK: - Init
    public init(_ code: Code, isControl: Bool = false, isShift: Bool = false) {
        self.code = code
        self.isControl = isControl
        self.isShift = isShift
    }

    public init(_ character: Character, isControl: Bool = false) {
        self.init(.character(character), isControl: isControl)
    }

    /// Nil for a key with Command or Option held, which belongs to the menu or writes a special character, and for a
    /// key that types nothing.
    init?(event: NSEvent) {
        let flags = event.modifierFlags
        guard !flags.contains(.command) else { return nil }
        let isControl = flags.contains(.control)
        let isShift = flags.contains(.shift)
        if let code = Self.named[event.keyCode] {
            self.init(code, isControl: isControl, isShift: isShift)
            return
        }
        // With Control held `characters` holds a control code, so the letter of the key is read without modifiers.
        // The key right of `P` is `[` for Vim also on a layout that writes a letter there, as the Czech one does.
        let typed = isControl && event.keyCode == 33
            ? "[" : isControl ? event.charactersIgnoringModifiers?.lowercased() : event.characters
        guard let character = typed?.first, !Self.isFunctionKey(character) else { return nil }
        // Option composes characters of its own on many layouts, such as @ or { on a Czech one; those are typed text.
        self.init(.character(character), isControl: isControl, isShift: isShift)
    }

    private static let named: [UInt16: Code] = [
        126: .up, 125: .down, 123: .left, 124: .right, 36: .return, 76: .return, 53: .escape, 49: .space, 48: .tab,
        51: .backspace, 117: .deleteForward, 115: .home, 119: .end, 116: .pageUp, 121: .pageDown
    ]

    private static func isFunctionKey(_ character: Character) -> Bool {
        character.unicodeScalars.contains { (0xF700...0xF8FF).contains($0.value) || $0.value < 0x20 }
    }
}
