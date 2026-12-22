import AppKit
import SwiftUI

/// Where a page opens.
public enum MacDisposition: Hashable, Sendable {

    /// In the tab (or the peek) the link is in.
    case current
    /// In a new tab in front.
    case newTab
    /// In a new tab behind the current one.
    case backgroundTab
    /// In the panel at the side of the page.
    case peek
    case newWindow
}

// MARK: - Modifiers
extension MacDisposition {

    /// What the modifier keys of a click ask for, as in a browser: ⌘ a tab behind, ⌘⇧ a tab in front, ⌥ the peek; nil
    /// without any of them.
    public init?(modifiers: NSEvent.ModifierFlags) {
        if modifiers.contains(.command) {
            self = modifiers.contains(.shift) ? .newTab : .backgroundTab
        } else if modifiers.contains(.option) {
            self = .peek
        } else {
            return nil
        }
    }

    /// What the modifier keys held now ask for.
    @MainActor public static var requested: MacDisposition? {
        MacDisposition(modifiers: NSApp?.currentEvent?.modifierFlags ?? NSEvent.modifierFlags)
    }
}
