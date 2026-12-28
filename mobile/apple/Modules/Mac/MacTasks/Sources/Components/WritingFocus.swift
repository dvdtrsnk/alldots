import AppKit

/// The text the person is writing in, wherever it is in the window or the popover in front.
@MainActor
enum WritingFocus {

    static var current: NSTextView? { NSApp.keyWindow?.firstResponder as? NSTextView }
}
