import AppKit

extension NSWindow {

    /// The view the person types in, to be made the first responder again later; nil when the window itself has the
    /// keyboard. A text field writes through an editor it shares with the others, which leaves it, so it is the field.
    var keyboardOwner: NSView? {
        guard let responder = firstResponder as? NSView else { return nil }
        let field = (responder as? NSTextView).flatMap { $0.isFieldEditor ? $0.delegate as? NSView : nil }
        return field ?? responder
    }
}
