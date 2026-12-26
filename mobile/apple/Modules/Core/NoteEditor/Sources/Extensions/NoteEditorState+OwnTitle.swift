import CoreKit

extension NoteEditorState {

    /// What the page is called: a subpage by the last step of its path, as the server titles the notes of every item
    /// alike, and any other page by that title.
    var ownTitle: String { path.last?.title ?? title }
}
