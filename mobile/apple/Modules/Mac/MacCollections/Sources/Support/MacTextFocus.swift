import AppKit

/// The text that has the keyboard, which a menu shortcut would otherwise take keys from.
@MainActor
enum MacTextFocus {

    /// Hands ⌘⌫ to the text being edited; false when there is none.
    static func deleteLine() -> Bool {
        guard let text = NSApp.keyWindow?.firstResponder as? any NSTextInputClient else { return false }
        text.doCommand(by: #selector(NSResponder.deleteToBeginningOfLine(_:)))
        return true
    }
}
