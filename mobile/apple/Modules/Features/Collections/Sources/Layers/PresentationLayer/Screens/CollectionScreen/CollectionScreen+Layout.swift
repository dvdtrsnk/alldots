import CoreKit
import SwiftUI

// MARK: - Layout labels and symbols
extension CollectionScreen {

    func layoutName(_ layout: CollectionLayout) -> Text {
        switch layout {
        case .list: Text("collection.layout.list", bundle: .module)
        case .gallery: Text("collection.layout.gallery", bundle: .module)
        case .board: Text("collection.layout.board", bundle: .module)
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
}
