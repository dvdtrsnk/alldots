import SwiftUI

// MARK: - Placement
public extension SearchFieldPlacement {

    /// The field under the navigation title on iPhone and iPad, which `isPresented` reveals and its cancel button
    /// closes; a Mac window has no such drawer, so its toolbar holds the field.
    static var titleDrawer: SearchFieldPlacement {
        #if os(iOS)
        .navigationBarDrawer(displayMode: .automatic)
        #else
        .toolbar
        #endif
    }
}
