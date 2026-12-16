import SwiftUI

// MARK: - Secondary click menu
extension View {

    /// The menu a secondary click opens on macOS. On iOS a long press on a list row is the hold that drags it, so the
    /// row keeps no context menu there and offers the same actions by swiping.
    public func secondaryClickMenu<Menu: View>(@ViewBuilder _ menu: () -> Menu) -> some View {
        #if os(macOS)
            contextMenu(menuItems: menu)
        #else
            self
        #endif
    }
}
