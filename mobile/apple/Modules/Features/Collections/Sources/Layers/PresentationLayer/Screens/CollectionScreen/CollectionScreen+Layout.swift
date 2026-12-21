import CoreKit
import DesignSystem
import SwiftUI

// MARK: - Layout labels and symbols
extension CollectionScreen {

    func layoutName(_ layout: CollectionLayout) -> String {
        switch layout {
        case .list: String(localized: "collection.layout.list", bundle: .module)
        case .gallery: String(localized: "collection.layout.gallery", bundle: .module)
        case .board: String(localized: "collection.layout.board", bundle: .module)
        }
    }

    func layoutSymbol(_ layout: CollectionLayout) -> String {
        switch layout {
        case .list: "list.bullet"
        case .gallery: "square.grid.2x2"
        case .board: "rectangle.split.3x1"
        }
    }

    func sortSymbol(_ axis: SortAxis, _ state: CollectionState) -> String {
        guard state.selectedSort == axis else { return "" }
        return state.descending ? "arrow.down" : "arrow.up"
    }

    @MainActor
    func optionEntries(_ state: CollectionState, send: @escaping (CollectionAction) -> Void) -> [BarMenuEntry] {
        var entries: [BarMenuEntry] = []
        if state.layouts.count > 1 {
            entries.append(.group(
                String(localized: "collection.layout", bundle: .module),
                inline: true,
                entries: state.layouts.map { layout in
                    .action(
                        layoutName(layout),
                        id: layoutSymbol(layout),
                        systemImage: layoutSymbol(layout),
                        isSelected: state.layout == layout
                    ) { send(.selectLayout(layout)) }
                }
            ))
        }
        if !state.sorts.isEmpty {
            entries.append(.group(
                String(localized: "collection.sort", bundle: .module),
                inline: true,
                entries: state.sorts.map { sort in
                    let symbol = sortSymbol(sort.axis, state)
                    return .action(
                        sort.name,
                        id: sort.name,
                        systemImage: symbol.isEmpty ? nil : symbol
                    ) { send(.selectSort(sort.axis)) }
                }
            ))
        }
        return entries
    }
}
