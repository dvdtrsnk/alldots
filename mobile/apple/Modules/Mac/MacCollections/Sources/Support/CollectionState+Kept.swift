import CoreKit

extension CollectionState {

    /// Whether the table holds one of `ids` for good here: an event whose calendar decides about it, or a copy of a
    /// health record. A selection with such a row is not deleted.
    func keptFromDeletion(_ ids: [String]) -> Bool {
        ids.contains { table?.locks[$0] != nil || table?.sharedRecords[$0] != nil }
    }
}
