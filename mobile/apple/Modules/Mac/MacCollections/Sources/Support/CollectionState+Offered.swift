import CoreKit

// MARK: - By role
extension CollectionState {

    /// "New" and an upload are there only for a person who may change the list.
    var offersNew: Bool { canCreate && !readOnly }

    var offersUpload: Bool { canUpload && !readOnly }
}
