import CoreKit

/// Whether the person may change the property. One who can only read a shared project keeps their own pin and areas,
/// and places the root of the project under a project of their own.
func mayEdit(_ propertyKey: String, readOnly: Bool, isShared: Bool) -> Bool {
    guard readOnly else { return true }
    return ["tags", "pinned"].contains(propertyKey) || (propertyKey == "parent" && isShared)
}

// MARK: - Rows
extension CollectionRow {

    func mayEdit(_ propertyKey: String) -> Bool {
        MacCollections.mayEdit(propertyKey, readOnly: readOnly, isShared: isShared)
    }

    /// The name of an event its calendar locks is the calendar's.
    func mayRename(lock: EventLock?) -> Bool { lock == nil && mayEdit("title") }
}
