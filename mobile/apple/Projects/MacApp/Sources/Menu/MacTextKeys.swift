import AppKit
import MacKit

/// The keys with ⌘ that write or move in a text: they are the text's while the person writes in one, also where a
/// command of the page has them.
@MainActor
enum MacTextKeys {

    private static let keys: Set<String> = [
        MacShortcut.delete, MacShortcut.leftArrow, MacShortcut.rightArrow, MacShortcut.upArrow, MacShortcut.downArrow
    ]

    /// The text in `window` that takes `shortcut`; nil when nobody writes there or the text has no use for it.
    static func text(taking shortcut: MacShortcut?, in window: NSWindow?) -> NSTextView? {
        guard let shortcut, keys.contains(shortcut.key), !shortcut.modifiers.contains(.control),
              let text = window?.firstResponder as? NSTextView, text.isEditable
        else { return nil }
        return text
    }
}
