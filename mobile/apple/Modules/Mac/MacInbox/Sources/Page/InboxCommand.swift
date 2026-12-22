import CoreKit
import MacKit

/// What a single key does in the Inbox while nothing is being typed.
enum InboxCommand: Equatable {

    /// Moves the selection by so many rows.
    case move(Int)
    case process
    case discard
    case undo
    case openResult
    case recompute
    /// Puts the keyboard into the first field of the card, or opens the text of a captured item.
    case edit
    case preview
    case capture
    /// Picks the nth type of a card that asks for one, from 0.
    case pickType(Int)
    /// Goes back to the list where the detail covers it.
    case back

    // MARK: - Init
    init?(_ press: MacKeyPress) {
        guard let command = press.isPlain ? Self.plain(press) : Self.withCommand(press) else { return nil }
        self = command
    }

    /// Whether holding the key down goes on doing it. A held Return would decide card after card.
    var repeats: Bool {
        if case .move = self { true } else { false }
    }

    private static func plain(_ press: MacKeyPress) -> InboxCommand? {
        switch press.key {
        case .downArrow: .move(1)
        case .upArrow: .move(-1)
        case .home: .move(-(Int.max / 2))
        case .end: .move(Int.max / 2)
        case .return: .process
        case .delete: .discard
        case .space: .preview
        case .escape: .back
        case .character(let key) where !press.isShift: letters[key]
        default: nil
        }
    }

    private static func withCommand(_ press: MacKeyPress) -> InboxCommand? {
        guard press.isCommand, !press.isShift, !press.isOption, !press.isControl else { return nil }
        return switch press.key {
        case .delete: .discard
        case .character("z"): .undo
        default: nil
        }
    }

    private static let letters: [String: InboxCommand] = {
        var letters: [String: InboxCommand] = [
            "j": .move(1), "k": .move(-1), "z": .undo, "o": .openResult, "r": .recompute, "e": .edit, "c": .capture
        ]
        for number in 1...9 { letters[String(number)] = .pickType(number - 1) }
        // The keys of the number row on a Czech keyboard, which has the digits under Shift.
        for (index, key) in ["+", "ě", "š", "č", "ř", "ž", "ý", "á", "í"].enumerated() {
            letters[key] = .pickType(index)
        }
        return letters
    }()
}
