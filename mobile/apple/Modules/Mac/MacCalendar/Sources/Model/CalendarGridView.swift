import AppKit

/// A grid of the calendar as the first responder: it answers the Edit menu with the selected item.
class CalendarGridView: NSView, NSMenuItemValidation {

    // MARK: - Dependencies
    weak var actions: (any CalendarGridActions)?

    // MARK: - Keyboard
    /// Takes the keyboard back once nothing stands beside an item any more; a field that has it keeps it.
    func takeKeyboard() {
        DispatchQueue.main.async { [weak self] in
            guard let self, let window, window.firstResponder === window else { return }
            window.makeFirstResponder(self)
        }
    }

    // MARK: - Edit menu
    @objc
    func cut(_ sender: Any?) { actions?.edit(.cut) }

    @objc
    func copy(_ sender: Any?) { actions?.edit(.copy) }

    @objc
    func paste(_ sender: Any?) { actions?.edit(.paste) }

    @objc
    func delete(_ sender: Any?) { actions?.edit(.delete) }

    func validateMenuItem(_ item: NSMenuItem) -> Bool {
        switch item.action {
        case #selector(cut): actions?.canEdit(.cut) ?? false
        case #selector(copy(_:)): actions?.canEdit(.copy) ?? false
        case #selector(paste): actions?.canEdit(.paste) ?? false
        case #selector(delete): actions?.canEdit(.delete) ?? false
        default: true
        }
    }
}
