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

    /// What the modifier keys of the click or key being handled ask for.
    @MainActor public static var requested: MacDisposition? {
        MacDisposition(modifiers: modifiers(
            of: NSApp?.currentEvent, at: ProcessInfo.processInfo.systemUptime, held: NSEvent.modifierFlags
        ))
    }

    /// The modifiers of `event`, or the ones `held` when it is over: a press of VoiceOver comes without an event, and
    /// AppKit then still names the one before, which can be a shortcut with ⌘.
    static func modifiers(
        of event: NSEvent?,
        at now: TimeInterval,
        held: NSEvent.ModifierFlags
    ) -> NSEvent.ModifierFlags {
        guard let event, now - event.timestamp < 0.5 else { return held }
        return event.modifierFlags
    }
}
