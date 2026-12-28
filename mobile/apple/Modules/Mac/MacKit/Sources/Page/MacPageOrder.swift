import SwiftUI

// MARK: - Order
extension View {

    /// Says what this page lists, in the order it shows it. While one of these things is open in the peek beside the
    /// page, the peek goes to the next and the previous one with its buttons and ⌃⌘↓ and ⌃⌘↑. nil says nothing, for a
    /// part of the page that is not in view.
    public func macPageOrder(_ order: [MacDestination]?) -> some View {
        modifier(MacPageOrderModifier(order: order))
    }
}

private struct MacPageOrderModifier: ViewModifier {

    let order: [MacDestination]?
    @Environment(\.macPageContext)
    private var context

    func body(content: Content) -> some View {
        content.onChange(of: order, initial: true) { order.map { context?.setOrder($0) } }
    }
}
