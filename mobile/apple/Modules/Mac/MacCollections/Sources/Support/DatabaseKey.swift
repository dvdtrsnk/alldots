import MacKit

/// The canonical keys of the databases this area treats specially.
enum DatabaseKey {

    static let projects = "projects"
    static let tasks = "tasks"
    static let threads = "threads"
    static let events = "events"
    static let files = "files"
    static let people = "people"
    static let companies = "companies"
    static let books = "books"
    static let movies = "movies"

    /// The database the items of the relation `propertyKey` are in.
    static func named(byRelation propertyKey: String) -> String {
        switch propertyKey {
        case "project", "parent": projects
        case "company": companies
        case "watchedWith": people
        default: propertyKey
        }
    }

    /// Books and films, whose items have a cover, a status, stars and notes.
    static func isMedia(_ key: String?) -> Bool {
        key == books || key == movies
    }

    /// The symbol of a database: the one its stored icon names, or its own. The threads and the messages of the mail
    /// share the envelope.
    static func symbol(icon: String?, key: String?) -> String {
        key == threads || key == "emails" ? "envelope" : MacSymbols.collection(icon: icon, ownerModuleId: key ?? "")
    }

    /// People and projects have round marks, everything else rounded squares, as on the iPhone.
    static func isRound(_ key: String?) -> Bool {
        key == people || key == projects
    }
}
