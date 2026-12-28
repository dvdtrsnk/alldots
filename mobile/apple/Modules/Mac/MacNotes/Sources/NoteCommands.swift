import AppKit
import CoreKit
import MacKit

/// The commands of a page of notes in the menu bar. The text view takes the same keys itself, so that they work in a
/// note inside another page too.
@MainActor
enum NoteCommands {

    static func all(_ editor: NoteEditor) -> [MacCommand] {
        let isOn = editor.isFocused && !editor.face.readOnly
        let moves: NSEvent.ModifierFlags = [.command, .control]
        let (enter, down) = (MacShortcut.return, MacShortcut.downArrow)
        let below = MacShortcut(enter, [.command, .option])
        let above = MacShortcut(enter, [.command, .option, .shift])
        return NoteEditorMark.allCases.map { mark in
            command("\(mark)", mark.titleKey, mark.shortcut, isOn) { [weak editor] in editor?.toggle(mark) }
        } + [
            command("clearFormat", "notes.format.clear", MacShortcut("\\"), isOn) { [weak editor] in
                editor?.clearFormat()
            },
            command("moveUp", "notes.menu.moveUp", MacShortcut(MacShortcut.upArrow, moves), isOn) { [weak editor] in
                editor?.moveChosen(upward: true)
            },
            command("moveDown", "notes.menu.moveDown", MacShortcut(down, moves), isOn) { [weak editor] in
                editor?.moveChosen(upward: false)
            },
            command("addBelow", "notes.menu.addBelow", below, isOn) { [weak editor] in editor?.addBlock(above: false) },
            command("addAbove", "notes.menu.addAbove", above, isOn) { [weak editor] in editor?.addBlock(above: true) },
            command("duplicate", "notes.menu.duplicate", MacShortcut("d"), isOn) { [weak editor] in
                guard let editor else { return }
                editor.duplicate(editor.chosenBlockIds)
            },
            command("folds", "notes.menu.toggleAll", MacShortcut("t", [.command, .option]), true) { [weak editor] in
                editor?.toggleAllFolds()
            }
        ]
    }

    private static func command(
        _ id: String,
        _ title: String.LocalizationValue,
        _ shortcut: MacShortcut,
        _ isEnabled: Bool,
        action: @escaping @MainActor () -> Void
    ) -> MacCommand {
        MacCommand(
            "notes.\(id)", title: String(localized: title, bundle: .module), shortcut: shortcut, isEnabled: isEnabled,
            action: action
        )
    }
}

// MARK: - Marks
extension NoteEditorMark {

    var titleKey: String.LocalizationValue {
        switch self {
        case .bold: "notes.format.bold"
        case .italic: "notes.format.italic"
        case .underline: "notes.format.underline"
        case .strike: "notes.format.strike"
        case .code: "notes.format.code"
        }
    }

    var shortcut: MacShortcut {
        switch self {
        case .bold: MacShortcut("b")
        case .italic: MacShortcut("i")
        case .underline: MacShortcut("u")
        case .strike: MacShortcut("s", [.command, .shift])
        case .code: MacShortcut("e")
        }
    }
}
