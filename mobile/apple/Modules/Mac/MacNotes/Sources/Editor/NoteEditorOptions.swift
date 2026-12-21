import AppKit
import CoreKit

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
    var onFocus: @MainActor (Bool) -> Void = { _ in }
    /// The caret leaves the first line of the note upward.
    var onLeaveUp: (@MainActor () -> Void)?
}
