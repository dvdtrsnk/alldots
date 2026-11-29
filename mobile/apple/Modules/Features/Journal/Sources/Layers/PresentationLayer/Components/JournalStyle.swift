import SwiftUI

// MARK: - Styling
extension View {

    /// The diary draws its own heading, so it hides the navigation bar on iOS while `hidden`; the Mac keeps its window
    /// toolbar.
    @ViewBuilder
    func journalNavigationBar(hidden: Bool) -> some View {
        #if os(iOS)
            // A small title: the bar holds only the check that ends a focused note, over the page as it was.
            toolbar(hidden ? .hidden : .automatic, for: .navigationBar)
                .navigationBarTitleDisplayMode(.inline)
        #else
            self
        #endif
    }
}
