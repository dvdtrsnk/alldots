package cz.alldots.app.presentation

import cz.alldots.app.domain.note.NotePathStep

/** The way to a subpage as the screen shows it. */
internal fun List<NotePathStep>.toPath(): List<NoteEditorPathStep> = map { it.toEditor() }

private fun NotePathStep.toEditor() = NoteEditorPathStep(
    itemId = itemId,
    title = title,
    databaseKey = databaseKey,
    journalPage = period?.let { JournalPageRef(it.type.toKind(), it.key) },
)
