import SwiftUI

/// A note that is a screen of its own shows its format bar itself; a note inside another screen leaves it to that
/// screen, whose bar spans the screen.
struct NoteOwnFormatBar: ViewModifier {

    let focus: NoteEditorFocus?

    func body(content: Content) -> some View {
        if let focus { content.noteFormatBar(focus) } else { content }
    }
}
