/// The SF Symbols of the databases and of the icon names the server stores, the same ones the iPhone app shows.
public enum MacSymbols {

    // MARK: - Names
    private static let named: [String: String] = [
        "compass": "safari",
        "folder": "folder",
        "checkmark-circle": "checkmark.circle",
        "person": "person",
        "people": "person.2",
        "document": "doc",
        "calendar": "calendar",
        "heart": "heart",
        "building": "building.2",
        "waveform": "waveform",
        "book": "book",
        "briefcase": "briefcase",
        "home": "house",
        "house": "house",
        "family": "person.2",
        "star": "star"
    ]

    private static let owners: [String: String] = [
        "projects": "folder",
        "tasks": "checkmark.circle",
        "people": "person.2",
        "files": "doc",
        "events": "calendar",
        "healthRecords": "cross.case",
        "companies": "building.2",
        "transcripts": "waveform",
        "journal": "book",
        "books": "books.vertical",
        "movies": "film",
        "recipes": "fork.knife"
    ]

    // MARK: - Symbols
    /// The symbol of a stored icon name, or nil for a name that is not known.
    public static func icon(_ name: String?) -> String? {
        name.flatMap { named[$0.lowercased()] }
    }

    /// The symbol of the database `key`, or of the module that owns one.
    public static func database(_ key: String?) -> String {
        key.flatMap { owners[$0] } ?? "square.stack"
    }

    /// The symbol of a collection: its stored icon, or that of the module that owns it.
    public static func collection(icon name: String?, ownerModuleId: String) -> String {
        icon(name) ?? database(ownerModuleId)
    }
}
