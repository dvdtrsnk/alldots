import Foundation

/// What the title field of a subpage holds, beside the title the page has. Only what the person typed is a draft, so a
/// title the field merely shows is never sent back over a newer one.
struct NoteTitleField: Equatable {

    // MARK: - Properties
    var text = ""
    private(set) var shown = ""

    /// The typed title that is not the page's, on one line.
    var draft: String? {
        let title = text.replacingOccurrences(of: "\n", with: " ")
        return title == shown ? nil : title
    }

    // MARK: - Methods
    /// The page has the title `title`. It replaces what the field shows, except what is being typed there.
    mutating func show(_ title: String, isEditing: Bool) {
        if !isEditing || draft == nil { text = title }
        shown = title
    }
}
