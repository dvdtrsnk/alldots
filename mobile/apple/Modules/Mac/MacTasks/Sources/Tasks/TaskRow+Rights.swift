import CoreKit

/// What the person may do with a task of the list.
extension TaskRow {

    var mayChange: Bool { !readOnly }

    /// Only a task of a shared project has people to assign it to.
    var canAssign: Bool { spaceId != nil && !readOnly }
}
