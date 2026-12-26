import CoreKit

extension CollectionTarget {

    /// The project the collection hangs on.
    public var ownerItemId: String? {
        switch self {
        case .whole: nil
        case .ofItem(_, _, let itemId, _): itemId
        case .matching(_, _, _, let subtreeOf, _): subtreeOf
        }
    }

    /// The item whose related collection it is, which may be of any database.
    public var filteredItemId: String? {
        if case .matching(_, _, _, _, let relatedTo) = self { relatedTo } else { nil }
    }
}
