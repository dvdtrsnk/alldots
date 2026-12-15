import SwiftUI

// MARK: - Collection search navigation
extension View {

    /// On iPhone search replaces the navigation bar; on Mac the window keeps its toolbar.
    public func collectionSearchNavigationHidden(_ hidden: Bool) -> some View {
        #if os(iOS)
            toolbar(hidden ? .hidden : .automatic, for: .navigationBar)
                .toolbar(hidden ? .hidden : .automatic, for: .tabBar)
        #else
            self
        #endif
    }
}
