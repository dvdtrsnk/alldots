import CoreKit
import MacKit

/// The commands of a page of notes in the menu bar. The text view takes the same keys itself, so that they work in a
/// note inside another page too.
@MainActor
enum NoteCommands {

    static func all(_ editor: NoteEditor) -> [MacCommand] {
        let marks: [(String, String.LocalizationValue, MacShortcut, NoteEditorMark)] = [
            ("bold", "notes.format.bold", MacShortcut("b"), .bold),
            ("italic", "notes.format.italic", MacShortcut("i"), .italic),
            ("underline", "notes.format.underline", MacShortcut("u"), .underline),
            ("strike", "notes.format.strike", MacShortcut("s", [.command, .shift]), .strike),
            ("code", "notes.format.code", MacShortcut("e"), .code),
        ]
        let isOn = editor.isFocused
        return marks.map { name, title, shortcut, mark in
            MacCommand(
                "notes.\(name)", title: String(localized: title, bundle: .module), shortcut: shortcut, isEnabled: isOn
            ) { [weak editor] in editor?.toggle(mark) }
        } + [
            command("moveUp", "notes.menu.moveUp", MacShortcut(MacShortcut.upArrow, [.command, .control]), isOn) {
                [weak editor] in editor?.moveChosen(up: true)
            },
            command("moveDown", "notes.menu.moveDown", MacShortcut(MacShortcut.downArrow, [.command, .control]), isOn) {
                [weak editor] in editor?.moveChosen(up: false)
            },
            command("duplicate", "notes.menu.duplicate", MacShortcut("d"), isOn) { [weak editor] in
                guard let editor else { return }
                editor.duplicate(editor.chosenBlockIds)
            },
            command("folds", "notes.menu.toggleAll", MacShortcut("t", [.command, .option]), true) { [weak editor] in
                editor?.toggleAllFolds()
            },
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
