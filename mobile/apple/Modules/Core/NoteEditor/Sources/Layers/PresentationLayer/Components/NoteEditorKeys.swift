import CoreKit
import SwiftUI

/// The keys of a hardware keyboard in the edited block: Return splits, replacing a selection, Shift-Return breaks the
/// line, Command-Return checks a to-do; Tab indents; the arrows leave the block at its ends; Delete at the end joins
/// the next block; Escape ends editing; Command-B, I, E and K format and link.
struct NoteEditorKeys: ViewModifier {

    // MARK: - Dependencies
    let actions: NoteKeyActions

    // MARK: - State
    /// What the key handlers reach the actions through. The system keeps the text view that was edited last, with its
    /// environment and so with the handlers, after the note is left: handlers that held the actions themselves would
    /// keep the whole note.
    @State private var link = NoteKeyLink()

    // MARK: - Body
    func body(content: Content) -> some View {
        link.actions = actions
        return content
            .onKeyPress(.return, phases: .down) { [link] press in link.press { $0.enter(press.modifiers) } }
            .onKeyPress(.tab, phases: .down) { [link] press in link.press { $0.tab(press.modifiers) } }
            .onKeyPress(.upArrow, phases: .down) { [link] _ in link.press { $0.leaveUp() } }
            .onKeyPress(.downArrow, phases: .down) { [link] _ in link.press { $0.leaveDown() } }
            .onKeyPress(.deleteForward, phases: .down) { [link] _ in link.press { $0.deleteForward() } }
            .onKeyPress(.escape, phases: .down) { [link] _ in link.press { $0.done() } }
            .onKeyPress(characters: NoteKeyActions.shortcuts, phases: .down) { [link] press in
                link.press { $0.shortcut(press.characters.lowercased(), press.modifiers) }
            }
            .onAppear { link.actions = actions }
            .onDisappear { link.actions = nil }
    }
}

// MARK: - Actions
/// What the keys do in the block as it is now.
struct NoteKeyActions {

    static let shortcuts = CharacterSet(charactersIn: "biekBIEK")

    let blockId: String
    let length: Int
    let cursor: (start: Int, end: Int)
    let onTyping: (NoteEditorTyping) -> Void
    let onKey: (NoteEditorKey) -> Void
    let onEnter: () -> Void
    let onSoftBreak: () -> Void

    // MARK: - Methods
    func enter(_ modifiers: EventModifiers) -> KeyPress.Result {
        if modifiers.contains(.shift) {
            onSoftBreak()
        } else if modifiers.contains(.command) {
            onTyping(.commandEnter(blockId: blockId))
        } else {
            onEnter()
        }
        return .handled
    }

    func tab(_ modifiers: EventModifiers) -> KeyPress.Result {
        onKey(.indent(modifiers.contains(.shift) ? -1 : 1))
        return .handled
    }

    func leaveUp() -> KeyPress.Result { leave(.previous, when: cursor.end == 0) }

    func leaveDown() -> KeyPress.Result { leave(.next, when: cursor.start == length) }

    func deleteForward() -> KeyPress.Result {
        guard cursor.start == length, cursor.end == length else { return .ignored }
        onTyping(.deleteAtEnd(blockId: blockId))
        return .handled
    }

    func done() -> KeyPress.Result {
        onKey(.done)
        return .handled
    }

    func shortcut(_ character: String, _ modifiers: EventModifiers) -> KeyPress.Result {
        guard modifiers.contains(.command) else { return .ignored }
        let mark: NoteEditorMark? = switch character {
        case "b": .bold
        case "i": .italic
        case "e": .code
        default: nil
        }
        if let mark {
            onTyping(.toggleMark(blockId: blockId, start: cursor.start, end: cursor.end, mark: mark))
        } else {
            onKey(.link)
        }
        return .handled
    }

    // MARK: - Private
    private func leave(_ key: NoteEditorKey, when atEnd: Bool) -> KeyPress.Result {
        guard atEnd else { return .ignored }
        onKey(key)
        return .handled
    }
}

/// Holds the actions of the edited block while it is on screen.
@MainActor
private final class NoteKeyLink {

    var actions: NoteKeyActions?

    func press(_ act: (NoteKeyActions) -> KeyPress.Result) -> KeyPress.Result {
        actions.map(act) ?? .ignored
    }
}
