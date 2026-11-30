import DesignSystem
import SwiftUI

/// The frame every collection shares: the items (list, gallery or board) and an optional slot for custom filters
/// directly under the search field. The items run on under the navigation bar and the search field, as in every
/// collection, so the top zone stays translucent and shows them scrolling by. The filters are an inset with no
/// background of its own: the items start below them and scroll under them, and the chips carry their own material.
/// A collection whose database declares no filters passes none and the items fill the screen.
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
        items.safeAreaInset(edge: .top, spacing: 0) { filters }
    }
}
