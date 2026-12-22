package cz.alldots.app.presentation

import cz.alldots.app.domain.InlineColor
import cz.alldots.app.domain.InlineRun
import cz.alldots.app.domain.PageBlockType
import cz.alldots.app.domain.note.NoteBlock
import cz.alldots.app.domain.note.NoteCaret
import cz.alldots.app.domain.note.NoteMark
import cz.alldots.app.domain.note.NoteMarker
import cz.alldots.app.domain.note.NoteMarkers
import cz.alldots.app.domain.note.NotePathStep

internal fun NoteEditorRun.toDomain() = InlineRun(
    text = text,
    bold = bold,
    italic = italic,
    code = code,
    link = link,
    strike = strike,
    underline = underline,
    color = color?.toDomain(),
    highlight = highlight?.toDomain(),
)

internal fun InlineRun.toEditor() = NoteEditorRun(
    text = text,
    bold = bold,
    italic = italic,
    code = code,
    link = link,
    strike = strike,
    underline = underline,
    color = color?.toEditor(),
    highlight = highlight?.toEditor(),
)

internal fun NoteEditorColor.toDomain(): InlineColor = InlineColor.valueOf(name)

internal fun InlineColor.toEditor(): NoteEditorColor = NoteEditorColor.valueOf(name)

internal fun NoteEditorBlockType.toDomain(): PageBlockType = PageBlockType.valueOf(name)

internal fun NoteEditorMark.toDomain(): NoteMark = NoteMark.valueOf(name)

private fun NotePathStep.toEditor() = NoteEditorPathStep(
    itemId = itemId,
    title = title,
    databaseKey = databaseKey,
    journalPage = period?.let { JournalPageRef(it.type.toKind(), it.key) },
)

internal fun List<NotePathStep>.toPath(): List<NoteEditorPathStep> = map { it.toEditor() }

internal fun NoteEditorCaret.toDomain() = NoteCaret(blockId, offset)

/** A block to insert; its marker is drawn, never stored. */
internal fun NoteEditorBlock.toDomain() = NoteBlock(
    id = id,
    type = type.toDomain(),
    indent = indent,
    done = done,
    runs = runs.map { it.toDomain() },
    pageId = pageId,
    toggle = toggle,
)

/** The blocks as the screen shows them, each with the marker it draws. */
internal fun List<NoteBlock>.toEditor(): List<NoteEditorBlock> = zip(NoteMarkers.of(this)) { block, marker ->
    NoteEditorBlock(
        id = block.id,
        type = NoteEditorBlockType.valueOf(block.type.name),
        indent = block.indent,
        done = block.done,
        runs = block.runs.map { it.toEditor() },
        pageId = block.pageId,
        toggle = block.toggle,
        marker = when (marker) {
            is NoteMarker.Bullet -> NoteEditorMarker.Bullet(marker.level)
            is NoteMarker.Number -> NoteEditorMarker.Number(marker.label)
            null -> null
        },
    )
}
