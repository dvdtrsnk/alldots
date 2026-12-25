/// What the title a person types into the field of a page replaces: the one the field held when the typing began, also
/// when the page got another one since.
struct NoteTitleTyping: Equatable {

    // MARK: - Properties
    private var began: String?
    /// The title sent last, until the page has another one or the rename failed.
    private var sent: String?

    // MARK: - Methods
    /// The typing begins on a page that is called `title`.
    mutating func begin(title: String) {
        began = sent ?? title
    }

    /// The page is called `title` from now on; `taken` when the field shows it instead of what it held.
    mutating func pageRenamed(to title: String, taken: Bool) {
        sent = nil
        if taken { began = title }
    }

    mutating func renameFailed() {
        sent = nil
    }

    /// The field sends `text` for a page that is called `title`: the title it was typed over, when that is another one.
    mutating func send(_ text: String, title: String) -> String? {
        defer {
            began = text
            if text != title { sent = text }
        }
        return began == title ? nil : began
    }
}
