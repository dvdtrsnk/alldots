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

    // MARK: - Drag
    /// Whether an item held at `point` left the grid, where it is not moved in time any more but is on its way to Semp:
    /// at a side, or over the top up to the header of the page. A little beyond an edge it still scrolls the grid.
    func isOutside(_ point: CGPoint) -> Bool {
        point.x < bounds.minX - 12 || point.x > bounds.maxX + 12 || point.y < bounds.minY - 20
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
