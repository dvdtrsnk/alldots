/// The starts of the titles of new subpages, typed in the page above before the subpage opened, by the subpage's id.
/// The two pages are two views the shell mounts, so the page above leaves the text here and the new one takes it.
@MainActor
enum NoteTitleStart {

    static var typed: [String: String] = [:]
}

/// What the person types while the server makes a subpage of the empty line `blockId`: the start of its title.
struct NoteTypedAhead: Equatable {

    /// The line, by the id it has now: a page read anew gives its blocks new ones.
    var blockId: String
    /// The subpages the note had when the making began.
    var pageIds: Set<String> = []
    var text = ""
}
