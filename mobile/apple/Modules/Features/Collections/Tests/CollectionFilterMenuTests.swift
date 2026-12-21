import CoreKit
import XCTest

@testable import CollectionsFeature

/// Checks that the filter button is in the bar from the first frame but offers a menu only once it has something to
/// choose.
final class CollectionFilterMenuTests: XCTestCase {

    @MainActor
    func testTheFilterButtonIsDimmedWhileThereIsNothingToChoose() {
        let loading = CollectionState()
        let item = CollectionFilterMenu.item(state: loading, send: { _ in })

        XCTAssertEqual(item.id, CollectionsIdentifiers.filterMenu)
        XCTAssertFalse(item.isEnabled)
    }

    @MainActor
    func testTheFilterButtonIsEnabledOnceQuickFiltersArrive() {
        let state = CollectionState(quickFilters: [QuickFilterChip(key: "active", label: "Active")])
        let item = CollectionFilterMenu.item(state: state, send: { _ in })

        XCTAssertTrue(item.isEnabled)
    }
}
