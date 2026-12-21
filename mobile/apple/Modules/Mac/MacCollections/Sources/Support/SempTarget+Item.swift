import CoreKit

// MARK: - Items for Semp
extension SempTarget {

    /// The item `id` of the database `databaseKey`, as Semp takes it.
    static func item(id: String, title: String, databaseKey: String?, meta: String? = nil) -> SempTarget {
        let kind: SempTargetKind = switch databaseKey {
        case DatabaseKey.projects: .project
        case DatabaseKey.people: .person
        case DatabaseKey.companies: .company
        case DatabaseKey.events: .event
        case DatabaseKey.files: .file
        default: .other
        }
        return SempTarget(kind: kind, title: title, meta: meta, itemId: id)
    }
}
