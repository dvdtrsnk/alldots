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
        modifier(ShownPopover(isPresented: isPresented, edge: edge, width: width, shown: content))
    }

    /// The same for an item: the popover shows while `item` has one.
    public func macPopover<Item: Identifiable, Content: View>(
        item: Binding<Item?>,
        edge: Edge = .bottom,
        width: CGFloat = 280,
        @ViewBuilder content: @escaping (Item) -> Content
    ) -> some View {
        modifier(ItemPopover(item: item, edge: edge, width: width, shown: content))
    }
}

// Named modifiers, for the same reason as `View.glassPopover` of DesignSystem: a Release build does not link otherwise.

private struct ShownPopover<Shown: View>: ViewModifier {

    let isPresented: Binding<Bool>
    let edge: Edge
    let width: CGFloat
    let shown: () -> Shown

    func body(content: Content) -> some View {
        content.popover(isPresented: isPresented, arrowEdge: edge) {
            shown().frame(width: width, alignment: .leading).font(MacTypography.body)
        }
    }
}

private struct ItemPopover<Item: Identifiable, Shown: View>: ViewModifier {

    let item: Binding<Item?>
    let edge: Edge
    let width: CGFloat
    let shown: (Item) -> Shown

    func body(content: Content) -> some View {
        content.popover(item: item, arrowEdge: edge) { item in
            shown(item).frame(width: width, alignment: .leading).font(MacTypography.body)
        }
    }
}
