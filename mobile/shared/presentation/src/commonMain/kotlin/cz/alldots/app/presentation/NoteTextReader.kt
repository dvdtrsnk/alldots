package cz.alldots.app.presentation

import cz.alldots.app.domain.note.NotePastedText

/** Reads text copied elsewhere into blocks to insert, for an editor that keeps formats when it pastes. */
object NoteTextReader {

    /**
     * The blocks of [text] pasted into [into], or on their own when it is `null`, by the rules of the domain's
     * `NotePastedText`: with [keepsFormats] several lines are read as Markdown.
     */
    fun read(text: String, into: NoteEditorBlock?, keepsFormats: Boolean): List<NoteEditorBlock> =
        NotePastedText.read(text, into?.toDomain(), keepsFormats).toEditor()
}
