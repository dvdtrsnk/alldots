@preconcurrency internal import SharedSDK

/// Text copied elsewhere, read into blocks to insert by the rules of the shared note.
public enum NotePastedText {

    /// Whether `text` is one web address and nothing else, which is pasted as a link.
    public static func isWebAddress(_ text: String) -> Bool {
        SharedSDK.NoteTextReader.shared.isWebAddress(text: text)
    }

    /// The blocks of `text` pasted into the block `target`, or on their own without one. Into code go its lines as
    /// code; otherwise a line without a Markdown prefix takes the list type of `target`. With `keepsFormats` several
    /// lines are read as Markdown, and one is taken as it is.
    public static func blocks(
        _ text: String, into target: NoteEditorBlock?, keepsFormats: Bool
    ) -> [NoteEditorBlock] {
        SharedSDK.NoteTextReader.shared.read(text: text, into: target?.shared, keepsFormats: keepsFormats)
            .map(NoteEditorBlock.init)
    }
}
