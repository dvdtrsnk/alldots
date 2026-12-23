package cz.alldots.app.presentation

import cz.alldots.app.domain.EditSempProjectAgent
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SempDriftChoice
import cz.alldots.app.domain.SempDriftFinding
import cz.alldots.app.domain.SempGuidance
import cz.alldots.app.domain.SempGuidanceDocument
import cz.alldots.app.domain.SempGuidanceSave
import cz.alldots.app.domain.rebased
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch

/**
 * The instructions of a project's agent and the finding about them. Saving a part and answering the finding both give
 * the instructions a new version, so one runs at a time: a part left while the finding is answered is saved after the
 * answer, over the version the answer gave.
 */
internal class SempAgentGuidanceFlow(
    private val projectId: String,
    private val edit: EditSempProjectAgent,
    private val host: FlowHost<SempProjectAgentState, SempProjectAgentEffect>,
    private val count: WriteCount,
    private val mayEdit: () -> Boolean,
) {
    /** The newest version the page knows, which [unsaved] was written over. */
    var document: SempGuidanceDocument? = null
        private set
    private var unsaved: SempGuidance? = null

    /** The running write met newer instructions, or a typed part gave way; the page says so once all is saved. */
    private var conflicted = false
    private var finding: SempDriftFinding? = null
    private var writing: Job? = null

    /**
     * Takes what a load read. The version of the page stays when instructions wait to be saved over it, when a write
     * is still to answer with a newer one, and when it changed since the load began with [before].
     */
    fun loaded(read: SempGuidanceDocument, before: SempGuidanceDocument?, finding: SempDriftFinding?) {
        val keeps = unsaved != null || writing?.isActive == true || document !== before
        document = document?.takeIf { keeps } ?: read
        this.finding = finding
    }

    /** [state] with the instructions, how their saving stands, and the finding. */
    fun shownIn(state: SempProjectAgentState): SempProjectAgentState = state.copy(
        sections = (unsaved ?: document?.guidance)?.toSections() ?: state.sections,
        saveState = when {
            writing?.isActive == true -> SempSaveState.SAVING
            unsaved != null -> SempSaveState.FAILED
            else -> SempSaveState.IDLE
        },
        finding = finding?.toFinding(),
    )

    /** Saves a part. One left by a member who may only read by now is not sent; it stays on the page as not saved. */
    fun save(section: SempSection, text: String) {
        val base = unsaved ?: document?.guidance ?: return
        val changed = base.with(section, text)
        if (changed == base) return
        if (unsaved == null && writing?.isActive != true) conflicted = false
        unsaved = changed
        if (mayEdit()) retry() else saveFailed()
    }

    /** Sends what is not saved, now or once the running write ended. */
    fun retry() {
        if (unsaved == null) return
        if (writing?.isActive == true) {
            host.update { it.copy(saveState = SempSaveState.SAVING) }
        } else {
            write(::sendUnsaved)
        }
    }

    /** Answers the finding, unless instructions wait to be saved or a write runs. */
    fun resolve(answer: SempDriftAnswer) {
        val current = finding?.takeIf { host.state.canAnswerFinding } ?: return
        val choice = when (answer) {
            SempDriftAnswer.ALLOW -> SempDriftChoice.ALLOW
            SempDriftAnswer.FORBID -> SempDriftChoice.FORBID
            SempDriftAnswer.DISMISS -> SempDriftChoice.DISMISS
        }
        conflicted = false
        write {
            send(current, choice)
            sendUnsaved()
        }
    }

    private fun write(work: suspend () -> Unit) {
        host.update { it.copy(saveState = SempSaveState.SAVING) }
        writing = host.scope.launch { work() }
    }

    private suspend fun send(answered: SempDriftFinding, choice: SempDriftChoice) {
        val result = guarded { edit.resolveDrift(projectId, answered, choice, document?.updatedAt) }
        currentCoroutineContext().ensureActive()
        val content = (result as? RepositoryResult.Content)?.value
        if (content is SempGuidanceSave.Saved && finding?.id == answered.id) finding = null
        count.add()
        content?.let { take(it, sent = null) }
        host.update {
            val shown = it.copy(finding = finding?.toFinding(), changeFailed = it.changeFailed || content == null)
            if (unsaved != null) shown else shown.answered(content, document, conflicted)
        }
    }

    /** Saves what waits, also what is typed meanwhile, for as long as the person may edit. */
    private suspend fun sendUnsaved() {
        var sending = unsaved
        while (sending != null) {
            val sent: SempGuidance = sending
            val result = if (mayEdit()) guarded { edit.saveGuidance(projectId, sent, document?.updatedAt) } else null
            currentCoroutineContext().ensureActive()
            val content = (result as? RepositoryResult.Content)?.value ?: return saveFailed()
            take(content, sent)
            host.update {
                if (unsaved == null) {
                    it.answered(content, document, conflicted)
                } else {
                    it.copy(saveState = SempSaveState.SAVING)
                }
            }
            sending = unsaved
        }
    }

    /**
     * Takes the version the server answered a write with; [sent] is what a save sent. When the version holds more than
     * what was sent, each part that waits to be saved moves onto it, and one that the version changed too gives way.
     */
    private fun take(content: SempGuidanceSave, sent: SempGuidance?) {
        val newer = content.document()
        if (sent != null && content is SempGuidanceSave.Saved) {
            if (unsaved == sent) unsaved = null
        } else {
            val moved = document?.let { unsaved?.rebased(from = it.guidance, onto = newer.guidance) }
            if (content is SempGuidanceSave.Conflict || moved?.lost == true) conflicted = true
            unsaved = moved?.guidance?.takeIf { it != newer.guidance }
        }
        document = newer
    }

    private fun saveFailed() = host.update {
        it.copy(saveState = SempSaveState.FAILED, sections = unsaved?.toSections() ?: it.sections)
    }
}

private fun SempGuidanceSave.document(): SempGuidanceDocument = when (this) {
    is SempGuidanceSave.Saved -> document
    is SempGuidanceSave.Conflict -> current
}

/** This state after a write that [content] answered, which left the page at [document]. */
private fun SempProjectAgentState.answered(
    content: SempGuidanceSave?,
    document: SempGuidanceDocument?,
    conflicted: Boolean,
) = copy(
    saveState = when {
        content == null -> SempSaveState.IDLE
        conflicted -> SempSaveState.CONFLICT
        else -> SempSaveState.SAVED
    },
    sections = document?.guidance?.toSections() ?: sections,
)
