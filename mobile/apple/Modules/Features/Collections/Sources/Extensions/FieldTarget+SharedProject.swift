import CoreKit

// MARK: - Shared projects
extension FieldTarget {

    /// Whether the target is the root of a shared project, which carries the mark.
    var isSharedProject: Bool { isShared && databaseKey == DatabaseKey.projects }
}
