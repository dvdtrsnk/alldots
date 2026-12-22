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
        case DatabaseKey.tasks: .task
        case DatabaseKey.books: .book
        case DatabaseKey.movies: .movie
        case "recipes": .recipe
        case "healthRecords": .health
        case "journal": .journal
        case "transcripts": .recording
        default: .other
        }
        return SempTarget(kind: kind, title: title, meta: meta, itemId: id)
    }
}
