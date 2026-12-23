package cz.alldots.app.presentation

import cz.alldots.app.domain.SempGuidance
import cz.alldots.app.domain.SempGuidanceDocument

/** The instructions of a project as the server has them, and what the person wrote over them. */
internal class SempInstructions {
    private var document: SempGuidanceDocument? = null

    /** The parts newer instructions took the place of, until the person writes them again. */
    private var refused: Map<SempSection, String> = emptyMap()

    /** The whole text with what the server does not have yet; `null` when it has everything. */
    var unsaved: SempGuidance? = null
        private set

    /** The version a save has to be made against. */
    val version: String? get() = document?.updatedAt

    /** Puts the instructions as the page shows them, and what of them is not saved, into [state]. */
    fun show(state: SempProjectAgentState): SempProjectAgentState = state.copy(
        sections = (unsaved ?: document?.guidance)?.toSections() ?: state.sections,
        hasUnsavedInstructions = unsaved != null,
        refusedInstructions = refused,
    )

    /** Writes one part; whether that changed anything. */
    fun write(section: SempSection, text: String): Boolean {
        val base = unsaved ?: document?.guidance ?: return false
        refused = refused - section
        val written = base.with(section, text)
        val isChange = written != base
        if (isChange) unsaved = written
        return isChange
    }

    /**
     * Takes [newer] as what the server has. The parts the person changed and did not save stay theirs over it, with the
     * lines [newer] adds to them; a part that [newer] changed in another way is refused. Whether any was.
     */
    fun take(newer: SempGuidanceDocument): Boolean {
        val before = document?.guidance
        val changes = changes()
        document = newer
        if (before == null || changes.isEmpty()) return false
        val merged = changes.mapValues { (section, mine) ->
            merge(mine, before.text(section), newer.guidance.text(section))
        }
        val clashes = changes.filterKeys { merged[it] == null }
        val kept = merged.mapNotNull { (section, text) -> text?.let { section to it } }.toMap()
        unsaved = newer.guidance.with(kept).takeIf { it != newer.guidance }
        refused = refused + clashes
        return clashes.isNotEmpty()
    }

    /** The server took [sent] and has [current] now; what was written meanwhile still waits. */
    fun saved(sent: SempGuidance, current: SempGuidanceDocument) {
        document = current
        if (unsaved == sent) unsaved = null
    }

    /** The server has newer instructions, which take the place of what was written here. */
    fun refuse(newer: SempGuidanceDocument) {
        refused = refused + changes().filter { (section, text) -> newer.guidance.text(section) != text }
        document = newer
        unsaved = null
    }

    private fun changes(): Map<SempSection, String> {
        val before = document?.guidance ?: return emptyMap()
        return unsaved?.changesFrom(before).orEmpty()
    }
}

/** [mine] and what [theirs] made of [base] in one text; `null` when they changed the same words. */
private fun merge(mine: String, base: String, theirs: String): String? {
    val added = theirs.removePrefix(base)
    val addsLines = theirs.startsWith(base) && (base.isEmpty() || base.endsWith("\n") || added.startsWith("\n"))
    return when {
        theirs == base || theirs == mine -> mine
        !addsLines -> null
        mine.isBlank() -> added.trimStart('\n')
        else -> mine.trimEnd('\n') + "\n" + added.trimStart('\n')
    }
}
