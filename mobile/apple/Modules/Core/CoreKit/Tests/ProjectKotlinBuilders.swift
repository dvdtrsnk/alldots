import SharedSDK

/// Kotlin project values for the mapping tests. Both modules declare the same type names, so each Kotlin type is
/// qualified.
enum ProjectKotlin {

    // MARK: - Builders
    /// A project the tree does not nest: no parent and nothing above it.
    static func topLevel(id: String, title: String, color: String? = nil) -> SharedSDK.ProjectRef {
        SharedSDK.ProjectRef(id: id, title: title, color: color, parentId: nil, ancestors: [],
            spaceId: nil, isShared: false, readOnly: false, eventColor: nil)
    }

    /// A project below others: `ancestors` are their names, the top-level project's first.
    static func nested(
        id: String,
        title: String,
        parentId: String,
        ancestors: [String],
        color: String? = nil
    ) -> SharedSDK.ProjectRef {
        SharedSDK.ProjectRef(id: id, title: title, color: color, parentId: parentId, ancestors: ancestors,
            spaceId: nil, isShared: false, readOnly: false, eventColor: nil)
    }
}
