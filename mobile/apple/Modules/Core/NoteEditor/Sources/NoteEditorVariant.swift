import CoreKit

/// Where the editor is shown. `full` is a page of its own, with its title and subpages; `light` is a note inside
/// another screen (a day's note, a task's description, an Inbox card), which offers no subpages.
public enum NoteEditorVariant: Equatable, Sendable {

    case full
    case light

    var offersSubpages: Bool { self == .full }

    /// Whether a swipe on `block` steps through its styles. A full page styles every block so; a light note only a
    /// block with text, and a swipe on an empty line goes to the screen around the note, as the diary's turn of the
    /// page.
    func stylesBySwipe(_ block: NoteEditorBlock) -> Bool {
        self == .full || block.runs.contains { !$0.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    }
}
