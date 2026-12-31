package cz.alldots.app.presentation

enum class SempFilePhase { UPLOADING, READY, FAILED }

/** Why a file is not attached: it is too large, the message has no room for it, or its upload failed. */
enum class SempFileProblem { TOO_LARGE, TOO_MANY, UPLOAD }

/** A file the person adds to the next message. [key] tells two files of the same name apart. */
data class SempFile(
    val key: String,
    val name: String,
    val mimeType: String,
    val phase: SempFilePhase,
    val problem: SempFileProblem?,
)

/** A mention in a text being written: the [length] UTF-16 units from [start] show as `@title` and stand for the item. */
data class SempDraftMention(
    val start: Int,
    val length: Int,
    val itemId: String,
    val databaseId: String,
    val title: String,
)

/** An object the person can mention. */
data class SempMentionSuggestion(
    val itemId: String,
    val databaseId: String,
    val databaseKey: String?,
    val kind: SempTargetKind,
    val title: String,
    val projectTitle: String?,
)

/**
 * The list of objects under the `@` being typed: the text from [start] to the cursor is replaced by the chosen
 * mention. While [loading], [suggestions] are those of the text typed before.
 */
data class SempMentionState(
    val start: Int,
    val query: String,
    val loading: Boolean,
    val suggestions: List<SempMentionSuggestion>,
    /** The search did not answer, which is no statement about what matches. */
    val failed: Boolean = false,
)

/** A mention in a sent message, where its `@title` is in the entry's text. */
data class SempEntryMention(val start: Int, val length: Int, val itemId: String, val databaseKey: String?)

enum class SempUndoPhase { AVAILABLE, UNDOING, UNDONE }

/** Taking back what a reply changed. [conflicts] counts the items left as they are, when the server said so. */
data class SempUndo(val phase: SempUndoPhase, val conflicts: Int)
