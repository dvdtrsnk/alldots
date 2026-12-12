import CoreKit
import SwiftUI

// MARK: - Menu
extension CalendarDayView {

    /// The menu of the selected item, a capsule beside it that comes out of it; it is there while the item is held and
    /// not being dragged, and not after a drop, which leaves the item held without it.
    @ViewBuilder var editMenu: some View {
        ZStack(alignment: .topLeading) {
            // A trace of a past day can be moved in time, but is not cut, copied, duplicated or deleted.
            if let item = selectedItem, item.kind != .trace, let anchor = selectedFrame, state.drag == nil,
                frames.menuHeldBackFor != item.id {
                let origin = CalendarMenuPlacement.origin(
                    menu: menuSize,
                    anchor: anchor,
                    container: CGSize(width: dayWidth, height: dayHeight),
                    top: headerHeight + Self.menuInset,
                    bottom: dayHeight - Self.menuInset
                )
                CalendarEditMenu(item: item) { menu($0, item) }
                    .id(item.id)
                    // A menu that turns into its card moves with it to where the card fits.
                    .onGeometryChange(for: CGSize.self, of: { $0.size }, action: { size in
                        if abs(size.height - menuSize.height) > Self.menuInset {
                            withAnimation(.spring(duration: 0.42, bounce: 0.2)) { menuSize = size }
                        } else {
                            menuSize = size
                        }
                    })
                    .offset(x: origin.x, y: origin.y)
                    // It comes out of the item with a spring and goes away blurring into a point, as the system's does.
                    .transition(.asymmetric(
                        insertion: .scale(scale: 0.86, anchor: .top).combined(with: .opacity),
                        removal: .modifier(
                            active: CalendarMenuFade(scale: 0.2, blur: 8, opacity: 0),
                            identity: CalendarMenuFade(scale: 1, blur: 0, opacity: 1)
                        )
                    ))
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .animation(.spring(duration: 0.3, bounce: 0.2), value: state.selectedItemId)
        .animation(.spring(duration: 0.3, bounce: 0.2), value: state.drag == nil)
        .zIndex(10)
    }

    /// A long press takes hold of `item` and shows its menu, also on an item a drop left held without it.
    func holdWithMenu(_ item: CalendarItem) {
        frames.menuHeldBackFor = nil
        viewModel.gesture(.select(itemId: item.id))
    }
}
