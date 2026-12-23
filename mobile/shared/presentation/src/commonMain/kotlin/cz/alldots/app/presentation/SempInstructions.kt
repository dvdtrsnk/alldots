package cz.alldots.app.presentation

import cz.alldots.app.domain.SempGuidance
import cz.alldots.app.domain.SempGuidanceDocument

/** The instructions of a project as the server has them, and what the person wrote over them. */
internal class SempInstructions {
    private var document: SempGuidanceDocument? = null

    /** The parts newer instructions took the place of, until the next save. */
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

    /** Takes [newer] as what the server has; the parts the person changed and did not save stay theirs over it. */
    fun take(newer: SempGuidanceDocument) {
        val changes = changes()
        if (unsaved != null) unsaved = newer.guidance.with(changes).takeIf { it != newer.guidance }
        document = newer
    }

    /** The server took [sent] and has [current] now; what was written meanwhile still waits. */
    fun saved(sent: SempGuidance, current: SempGuidanceDocument) {
        document = current
        if (unsaved == sent) unsaved = null
        refused = emptyMap()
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
