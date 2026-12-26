import Foundation

/// What the view around a note asks of its editor.
struct NoteEditorOptions {

    var bodySize: CGFloat = 15
    var scale: CGFloat = 1
    /// The width left of the text for the handle of a block; 0 shows no handles.
    var gutter: CGFloat = 0
    /// What an empty note shows, instead of "Start writing…".
    var placeholder: String?
    /// Whether a block can become a subpage.
    var offersSubpages = false
    /// The identity of the note, by which copied subpages know the note they came from.
    var noteId = ""
    /// The tenant of the page the note is on, which its links and subpages are opened in.
    var spaceId: String?
    /// Whether the note is kept as text by its owner, who saves it.
    var keepsText = false
    /// Whether the note is a part of a page, which stays when the note is gone.
    var isEmbedded = false
    /// What the page around the note is called, in the path of its subpages; nil takes the title of the note.
    var title: String?
    /// The names of the pages above it, outermost first.
    var trail: [String] = []
    var onFocus: @MainActor (Bool) -> Void = { _ in }
    /// Gets the Markdown of a note kept as text, and the owner's text it was typed over when the owner has another one.
    var onTextChanged: @MainActor (String, String?) -> Void = { _, _ in }
    /// The caret leaves the first line of the note upward; `false` when nothing is there to take it.
    var onLeaveUp: @MainActor () -> Bool = { false }
}
