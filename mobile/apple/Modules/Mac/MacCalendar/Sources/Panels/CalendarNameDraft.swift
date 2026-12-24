import Foundation

/// The name in the field of a calendar's settings. Only what the person typed is written: a field that was not touched
/// follows a new name from elsewhere instead of putting the old one back.
struct CalendarNameDraft: Equatable {

    // MARK: - Properties
    var text: String
    private var stored: String

    // MARK: - Init
    init(_ stored: String) {
        text = stored
        self.stored = stored
    }

    // MARK: - Methods
    mutating func follow(_ name: String) {
        if text == stored { text = name }
        stored = name
    }

    /// The name to write; nil when nothing was typed or only spaces are left.
    var change: String? {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        return text == stored || trimmed.isEmpty || trimmed == stored ? nil : trimmed
    }
}
