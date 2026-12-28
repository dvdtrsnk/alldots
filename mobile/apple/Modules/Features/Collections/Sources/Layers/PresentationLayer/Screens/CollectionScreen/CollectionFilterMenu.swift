import CoreKit
import DesignSystem
import SwiftUI

/// The filter button of a collection's toolbar: a system menu with the quick filters the server declares for the
/// database as a picker, and the full filter sheet below them. The symbol is filled while any filter narrows the
/// collection beyond the quick filter. The button is dimmed while there is nothing to choose yet.
enum CollectionFilterMenu {

    // MARK: - Item
    @MainActor
    static func item(state: CollectionState, send: @escaping (CollectionAction) -> Void) -> BarItem {
        let entries = entries(state: state, send: send)
        return .menu(
            id: CollectionsIdentifiers.filterMenu,
            label: String(localized: "filter.button", bundle: .module),
            systemImage: state.activeFilterCount > 0
                ? "line.3.horizontal.decrease.circle.fill"
                : "line.3.horizontal.decrease.circle",
            isEnabled: !entries.isEmpty,
            entries: entries
        )
    }
}

// MARK: - Entries
private extension CollectionFilterMenu {

    @MainActor
    static func entries(state: CollectionState, send: @escaping (CollectionAction) -> Void) -> [BarMenuEntry] {
        var entries: [BarMenuEntry] = []
        if !state.quickFilters.isEmpty {
            let choices = state.quickFilters.map { chip in
                BarMenuEntry.action(chip.label, id: chip.key, isSelected: state.selectedQuickFilter == chip.key) {
                    if chip.key != state.selectedQuickFilter { send(.selectQuickFilter(chip.key)) }
                }
            }
            entries.append(.group(
                String(localized: "collection.quickFilters", bundle: .module),
                inline: true,
                entries: choices
            ))
        }
        if state.header != nil {
            entries.append(.action(
                filtersTitle(state),
                id: CollectionsIdentifiers.filterButton,
                systemImage: "slider.horizontal.3"
            ) { send(.filter(.open)) })
        }
        return entries
    }

    /// "Filters" with the number of filters set in the sheet, when there are any.
    static func filtersTitle(_ state: CollectionState) -> String {
        guard state.activeFilterCount > 0 else { return String(localized: "collection.filters.more", bundle: .module) }
        return String(
            format: String(localized: "collection.filters.moreCount", bundle: .module),
            locale: .current,
            state.activeFilterCount
        )
    }
}
