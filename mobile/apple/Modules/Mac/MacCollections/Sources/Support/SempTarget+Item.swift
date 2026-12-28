import CoreKit

// MARK: - Items for Semp
extension SempTarget {

    /// The item `id` of the database `databaseKey`, as Semp takes it.
    static func item(
        id: String, title: String, databaseKey: String?, meta: String? = nil, spaceId: String? = nil
    ) -> SempTarget {
        SempTarget(
            kind: SempTargetKind(databaseKey: databaseKey), title: title, meta: meta, itemId: id, spaceId: spaceId
        )
    }
}
