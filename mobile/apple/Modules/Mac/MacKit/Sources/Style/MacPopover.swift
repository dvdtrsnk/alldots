import SwiftUI

// MARK: - Popover
extension View {

    /// A popover of the app's look for a small edit, a picker or an event: `width` wide and as tall as its content,
    /// which scrolls by itself where it can grow long. Escape and a click outside close it. It keeps the environment
    /// of the page, the `macNavigator` included.
    public func macPopover<Content: View>(
        isPresented: Binding<Bool>,
        edge: Edge = .bottom,
        width: CGFloat = 280,
        @ViewBuilder content: @escaping () -> Content
    ) -> some View {
        popover(isPresented: isPresented, arrowEdge: edge) {
            content().frame(width: width, alignment: .leading).font(MacTypography.body)
        }
    }

    /// The same for an item: the popover shows while `item` has one.
    public func macPopover<Item: Identifiable, Content: View>(
        item: Binding<Item?>,
        edge: Edge = .bottom,
        width: CGFloat = 280,
        @ViewBuilder content: @escaping (Item) -> Content
    ) -> some View {
        popover(item: item, arrowEdge: edge) { item in
            content(item).frame(width: width, alignment: .leading).font(MacTypography.body)
        }
    }
}
