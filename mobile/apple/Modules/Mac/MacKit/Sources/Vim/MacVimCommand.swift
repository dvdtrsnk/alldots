import Foundation

/// A move of the cursor, which an operator can also take as its range.
enum MacVimMotion: Equatable {

    // `up` is what the key and the direction are called.
    // swiftlint:disable:next identifier_name
    case left, right, up, down
    case wordNext(big: Bool), wordEnd(big: Bool), wordBack(big: Bool), wordBackEnd(big: Bool)
    case lineStart, firstNonBlank, lineEnd, column
    case lineDown, lineUp, currentLine
    case textStart, textEnd
    case find(Character, forward: Bool, till: Bool)
    case repeatFind(reversed: Bool)
    case bracket
    case paragraph(forward: Bool)
    case sentence(forward: Bool)
    case mark(Character, linewise: Bool)
    case search(reversed: Bool)
    case wordUnderCursor(forward: Bool)
    /// A search typed as the range of an operator, as in `d/word`.
    case searchFor(String, forward: Bool)
}

enum MacVimOperator: Equatable {

    case delete, change, yank, indent, outdent, lowercase, uppercase, swapCase
}

/// What an operator works on.
enum MacVimTarget: Equatable {

    /// As many characters or lines as a selection had, for `.` after it.
    case extent(Int, linewise: Bool)
    case motion(MacVimMotion)
    case object(Character, around: Bool)
    case lines
}

enum MacVimInsertPlace: Equatable {

    case here, after, lineFirstNonBlank, lineStart, lineEnd, below, above
}

enum MacVimAction: Equatable {

    case move(MacVimMotion)
    case operate(MacVimOperator, MacVimTarget)
    case insert(MacVimInsertPlace)
    case replaceMode
    case deleteCharacters(backward: Bool)
    case substitute
    case replaceCharacter(Character)
    case toggleCase
    case join(spaced: Bool)
    case paste(below: Bool)
    case undo, redo, repeatChange
    case visual(linewise: Bool)
    case reselect
    case swapEnds
    case selectObject(Character, around: Bool)
    case startMacro(Character), stopMacro, playMacro(Character)
    case setMark(Character)
    case commandLine(Character)
    case add(Int)
    case scrollHalf(down: Bool), scrollPage(down: Bool), center, top, bottom
    case activate
}

/// One command of normal or visual mode as typed: `"a3dw`.
struct MacVimCommand: Equatable {

    var register: Character?
    var count: Int?
    var action: MacVimAction

    var times: Int { max(count ?? 1, 1) }
}

/// Reads a command out of the keys typed so far.
struct MacVimParser {

    // MARK: - Result
    enum Result: Equatable {

        /// The keys are the start of a command.
        case incomplete
        /// The keys are no command.
        case invalid
        case command(MacVimCommand)
    }

    private enum Failure: Error {

        case incomplete, invalid
    }

    // MARK: - Properties
    private let keys: [MacVimKey]
    private let isVisual: Bool
    private let isRecording: Bool
    private var index = 0

    // MARK: - Init
    init(keys: [MacVimKey], isVisual: Bool, isRecording: Bool) {
        self.keys = keys
        self.isVisual = isVisual
        self.isRecording = isRecording
    }

    // MARK: - Methods
    mutating func parse() -> Result {
        do {
            return .command(try command())
        } catch Failure.incomplete {
            return .incomplete
        } catch {
            return .invalid
        }
    }

    // MARK: - Private
    private mutating func take() throws -> MacVimKey {
        guard index < keys.count else { throw Failure.incomplete }
        defer { index += 1 }
        return keys[index]
    }

    private var peek: MacVimKey? { index < keys.count ? keys[index] : nil }

    /// A character given to a command, such as the target of `f`.
    private mutating func argument() throws -> Character {
        let key = try take()
        if key.code == .space { return " " }
        if key.code == .tab { return "\t" }
        guard let character = key.character else { throw Failure.invalid }
        return character
    }

    private mutating func number() -> Int? {
        var value: Int?
        while let digit = peek?.character.flatMap(\.wholeNumberValue), peek?.character?.isASCII == true,
              value != nil || digit != 0 {
            value = min((value ?? 0) * 10 + digit, 100_000)
            index += 1
        }
        return value
    }

    private mutating func command() throws -> MacVimCommand {
        var register: Character?
        if peek?.character == "\"" {
            index += 1
            register = try argument()
        }
        let count = number()
        let key = try take()
        if let character = key.character, let operation = try operation(character) {
            if isVisual { return MacVimCommand(register: register, count: count, action: .operate(operation, .lines)) }
            let inner = number()
            let target = try target(of: operation)
            let total = count == nil && inner == nil ? nil : (count ?? 1) * (inner ?? 1)
            return MacVimCommand(register: register, count: total, action: .operate(operation, target))
        }
        let action = try isVisual ? visualAction(key) : normalAction(key)
        return MacVimCommand(register: register, count: count, action: action)
    }

    private mutating func operation(_ character: Character) throws -> MacVimOperator? {
        switch character {
        case "d": return .delete
        case "c": return .change
        case "y": return .yank
        case ">": return .indent
        case "<": return .outdent
        case "g":
            guard index < keys.count else { throw Failure.incomplete }
            let operation: MacVimOperator? = switch keys[index].character {
            case "u": .lowercase
            case "U": .uppercase
            case "~": .swapCase
            default: nil
            }
            if operation != nil { index += 1 }
            return operation
        default: return nil
        }
    }

    private mutating func target(of operation: MacVimOperator) throws -> MacVimTarget {
        let key = try take()
        if let character = key.character {
            if character == "i" || character == "a" {
                return .object(try argument(), around: character == "a")
            }
            if Self.doubled[operation] == character { return .lines }
            if character == "/" || character == "?" { return .motion(try search(forward: character == "/")) }
        }
        return .motion(try motion(key))
    }

    private mutating func search(forward: Bool) throws -> MacVimMotion {
        var pattern = ""
        while true {
            let key = try take()
            switch key.code {
            case .return:
                guard !pattern.isEmpty else { throw Failure.invalid }
                return .searchFor(pattern, forward: forward)
            case .backspace: pattern = String(pattern.dropLast())
            case .space: pattern += " "
            case .character(let character): pattern.append(character)
            default: throw Failure.invalid
            }
        }
    }

    private static let doubled: [MacVimOperator: Character] = [
        .delete: "d", .change: "c", .yank: "y", .indent: ">", .outdent: "<", .lowercase: "u", .uppercase: "U",
        .swapCase: "~"
    ]

    private mutating func motion(_ key: MacVimKey) throws -> MacVimMotion {
        if key.isControl { return try controlMotion(key) }
        switch key.code {
        case .left, .backspace: return .left
        case .right, .space: return .right
        case .up: return .up
        case .down: return .down
        case .home: return .lineStart
        case .end: return .lineEnd
        case .character(let character): return try motion(character)
        case .escape, .return, .deleteForward, .tab, .pageUp, .pageDown: throw Failure.invalid
        }
    }

}

// MARK: - Motions and actions
extension MacVimParser {

    private static let motions: [Character: MacVimMotion] = [
        "h": .left, "l": .right, "j": .down, "k": .up,
        "w": .wordNext(big: false), "W": .wordNext(big: true),
        "e": .wordEnd(big: false), "E": .wordEnd(big: true),
        "b": .wordBack(big: false), "B": .wordBack(big: true),
        "0": .lineStart, "^": .firstNonBlank, "$": .lineEnd, "|": .column,
        "+": .lineDown, "-": .lineUp, "_": .currentLine, "G": .textEnd,
        ";": .repeatFind(reversed: false), ",": .repeatFind(reversed: true),
        "%": .bracket, "}": .paragraph(forward: true), "{": .paragraph(forward: false),
        ")": .sentence(forward: true), "(": .sentence(forward: false),
        "n": .search(reversed: false), "N": .search(reversed: true),
        "*": .wordUnderCursor(forward: true), "#": .wordUnderCursor(forward: false)
    ]

    private mutating func motion(_ character: Character) throws -> MacVimMotion {
        if let motion = Self.motions[character] { return motion }
        switch character {
        case "f": return .find(try argument(), forward: true, till: false)
        case "F": return .find(try argument(), forward: false, till: false)
        case "t": return .find(try argument(), forward: true, till: true)
        case "T": return .find(try argument(), forward: false, till: true)
        case "'": return .mark(try argument(), linewise: true)
        case "`": return .mark(try argument(), linewise: false)
        case "g": return try motionAfterG()
        default: throw Failure.invalid
        }
    }

    private func controlMotion(_ key: MacVimKey) throws -> MacVimMotion {
        switch key.code {
        case .character("h"): return .left
        case .character("j"), .character("n"): return .down
        case .character("p"): return .up
        default: throw Failure.invalid
        }
    }

    private mutating func motionAfterG() throws -> MacVimMotion {
        switch try argument() {
        case "g": return .textStart
        case "e": return .wordBackEnd(big: false)
        case "E": return .wordBackEnd(big: true)
        case "j": return .down
        case "k": return .up
        case "_": return .lineEnd
        case "0": return .lineStart
        default: throw Failure.invalid
        }
    }

    private static let controlScrolls: [Character: MacVimAction] = [
        "d": .scrollHalf(down: true), "u": .scrollHalf(down: false),
        "f": .scrollPage(down: true), "b": .scrollPage(down: false)
    ]

    /// Keys that mean the same in normal and visual mode.
    private mutating func commonAction(_ key: MacVimKey) throws -> MacVimAction? {
        if key.isControl {
            guard case .character(let letter) = key.code else { return nil }
            return Self.controlScrolls[letter]
        }
        if key.code == .pageDown { return .scrollPage(down: true) }
        if key.code == .pageUp { return .scrollPage(down: false) }
        guard let character = key.character else { return nil }
        switch character {
        case ":", "/", "?": return .commandLine(character)
        case "z":
            switch try argument() {
            case "z", ".": return .center
            case "t": return .top
            case "b", "-": return .bottom
            default: throw Failure.invalid
            }
        default: return nil
        }
    }

    private mutating func normalAction(_ key: MacVimKey) throws -> MacVimAction {
        if let action = try commonAction(key) { return action }
        if key.isControl {
            switch key.code {
            case .character("r"): return .redo
            case .character("a"): return .add(1)
            case .character("x"): return .add(-1)
            default: return .move(try motion(key))
            }
        }
        if key.code == .return { return .activate }
        if key.code == .deleteForward { return .deleteCharacters(backward: false) }
        if let character = key.character, let action = try normalAction(character) { return action }
        return .move(try motion(key))
    }

    private static let actions: [Character: MacVimAction] = [
        "i": .insert(.here), "a": .insert(.after), "I": .insert(.lineFirstNonBlank), "A": .insert(.lineEnd),
        "o": .insert(.below), "O": .insert(.above), "R": .replaceMode,
        "x": .deleteCharacters(backward: false), "X": .deleteCharacters(backward: true),
        "s": .substitute, "~": .toggleCase, "J": .join(spaced: true),
        "p": .paste(below: true), "P": .paste(below: false),
        "u": .undo, ".": .repeatChange,
        "v": .visual(linewise: false), "V": .visual(linewise: true),
        "D": .operate(.delete, .motion(.lineEnd)), "C": .operate(.change, .motion(.lineEnd)),
        "Y": .operate(.yank, .lines), "S": .operate(.change, .lines)
    ]

    private mutating func normalAction(_ character: Character) throws -> MacVimAction? {
        if let action = Self.actions[character] { return action }
        switch character {
        case "r": return .replaceCharacter(try argument())
        case "m": return .setMark(try argument())
        case "q": return isRecording ? .stopMacro : .startMacro(try argument())
        case "@": return .playMacro(try argument())
        case "g":
            guard let next = peek?.character else { throw Failure.incomplete }
            switch next {
            case "v":
                index += 1
                return .reselect
            case "J":
                index += 1
                return .join(spaced: false)
            default: return nil
            }
        default: return nil
        }
    }

    private static let visualActions: [Character: MacVimAction] = [
        "x": .operate(.delete, .lines), "s": .operate(.change, .lines),
        "u": .operate(.lowercase, .lines), "U": .operate(.uppercase, .lines), "~": .operate(.swapCase, .lines),
        "J": .join(spaced: true), "p": .paste(below: true), "P": .paste(below: false),
        "o": .swapEnds, "O": .swapEnds, "v": .visual(linewise: false), "V": .visual(linewise: true)
    ]

    private mutating func visualAction(_ key: MacVimKey) throws -> MacVimAction {
        if let action = try commonAction(key) { return action }
        if let character = key.character {
            if let action = Self.visualActions[character] { return action }
            switch character {
            case "D", "X": return .operate(.delete, .motion(.currentLine))
            case "C", "S", "R": return .operate(.change, .motion(.currentLine))
            case "Y": return .operate(.yank, .motion(.currentLine))
            case "r": return .replaceCharacter(try argument())
            case "i", "a": return .selectObject(try argument(), around: character == "a")
            default: break
            }
        }
        if key.code == .deleteForward { return .operate(.delete, .lines) }
        return .move(try motion(key))
    }
}
