import DesignSystem
import SwiftUI

/// The frame every collection shares: an optional slot for custom filters directly under the search field, and the
/// items (list, gallery or board) below it. The filters take their own place in the layout instead of floating over
/// the items, so no layer of glass lies over the first rows. A collection whose database declares no filters passes
/// none and the items fill the screen.
struct CollectionContainer<Filters: View, Items: View>: View {

    // MARK: - Dependencies
    private let filters: Filters
    private let items: Items

    // MARK: - Init
    init(@ViewBuilder filters: () -> Filters, @ViewBuilder items: () -> Items) {
        self.filters = filters()
        self.items = items()
    }

    // MARK: - Body
    var body: some View {
        VStack(spacing: 0) {
            filters
            items
        }
    }
}
