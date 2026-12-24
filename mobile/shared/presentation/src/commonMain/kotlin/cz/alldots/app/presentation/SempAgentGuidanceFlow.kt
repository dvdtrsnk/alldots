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

    /** The typed parts that gave way to newer ones, until the person writes them again. */
    private var refused: Map<SempSection, String> = emptyMap()

    /** A write met newer instructions, or a typed part gave way; the page says so once all is saved. */
    private var conflicted = false
    private var finding: SempDriftFinding? = null
    private var writing: Job? = null

    /** What the page shows: the instructions with every part that waits to be saved. */
    private val shown: SempGuidance? get() = unsaved ?: document?.guidance
    private val settled: Boolean get() = unsaved == null && writing?.isActive != true

    /** Where the saving stands once a write ended: what waits is sent next. */
    private val written: SempSaveState
        get() = when {
            unsaved != null -> SempSaveState.SAVING
            conflicted -> SempSaveState.CONFLICT
            else -> SempSaveState.SAVED
        }

    /** A load begins: a conflict the page has shown is over, one that comes up from here on is still to be shown. */
    fun loading() {
        if (settled) conflicted = false
    }

    /**
     * Takes what a load read. The version of the page stays when instructions wait to be saved over it, when a write
     * is still to answer with a newer one, and when it changed since the load began with [before].
     */
    fun loaded(read: SempGuidanceDocument, before: SempGuidanceDocument?, finding: SempDriftFinding?) {
        val keeps = unsaved != null || writing?.isActive == true || document !== before
        document = document?.takeIf { keeps } ?: read
        this.finding = finding
    }

    /**
     * [state] with the instructions, how their saving stands, and the finding. A page that is [loading] shows no finding,
     * which is then not answered either.
     */
    fun shownIn(state: SempProjectAgentState, loading: Boolean = false): SempProjectAgentState = state.showing(
        when {
            writing?.isActive == true -> SempSaveState.SAVING
            unsaved != null -> SempSaveState.FAILED
            conflicted -> SempSaveState.CONFLICT
            else -> SempSaveState.IDLE
        },
    ).copy(finding = finding?.takeUnless { loading }?.toFinding())

    /**
     * Saves a part the person changed from [from] to [text]. It gives way when the part holds another text by now, as
     * one that met it in a write does; what the person saved or left before is on the page, so it is no other text.
     * A part left by a member who may only read by now is not sent; it stays on the page as not saved.
     */
    fun save(section: SempSection, from: String, text: String) {
        val now = shown ?: return
        val typed = now.with(section, text.kept()).rebased(from = now.with(section, from.kept()), onto = now)
        refused = if (typed.lost) refused + (section to text.kept()) else refused - section
        host.update { it.copy(refusedInstructions = refused) }
        if (typed.guidance == now && !typed.lost) return
        if (settled) conflicted = typed.lost
        when {
            !typed.lost -> {
                unsaved = typed.guidance
                if (mayEdit()) retry() else host.update { it.showing(SempSaveState.FAILED) }
            }
            settled -> host.update { it.showing(SempSaveState.CONFLICT) }
            else -> conflicted = true
        }
    }

    /** Sends what is not saved, now or once the running write ended. */
    fun retry() {
        if (unsaved == null) return
        host.update { it.showing(SempSaveState.SAVING) }
        if (writing?.isActive != true) writing = host.scope.launch { sendUnsaved() }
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
        host.update { it.showing(SempSaveState.SAVING) }
        writing = host.scope.launch {
            send(current, choice)
            sendUnsaved()
        }
    }

    private suspend fun send(answered: SempDriftFinding, choice: SempDriftChoice) {
        val result = guarded { edit.resolveDrift(projectId, answered, choice, document?.updatedAt) }
        currentCoroutineContext().ensureActive()
        val content = (result as? RepositoryResult.Content)?.value
        if (content is SempGuidanceSave.Saved && finding?.id == answered.id) finding = null
        count.add()
        content?.let { take(it, sent = null) }
        val nothingToSay = content == null && unsaved == null && !conflicted
        host.update {
            it.showing(if (nothingToSay) SempSaveState.IDLE else written)
                .copy(finding = finding?.toFinding(), changeFailed = it.changeFailed || content == null)
        }
    }

    /** Saves what waits, also what is typed meanwhile, for as long as the person may edit. */
    private suspend fun sendUnsaved() {
        var sending = unsaved
        while (sending != null) {
            val sent: SempGuidance = sending
            val result = if (mayEdit()) guarded { edit.saveGuidance(projectId, sent, document?.updatedAt) } else null
            currentCoroutineContext().ensureActive()
            val content = (result as? RepositoryResult.Content)?.value
                ?: return host.update { it.showing(SempSaveState.FAILED) }
            take(content, sent)
            host.update { it.showing(written) }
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
            val typed = document?.let { unsaved?.changesFrom(it.guidance) }.orEmpty()
            refused = refused + typed.filter { (section, text) -> moved?.guidance?.text(section) != text }
            if (content is SempGuidanceSave.Conflict || moved?.lost == true) conflicted = true
            unsaved = moved?.guidance?.takeIf { it != newer.guidance }
        }
        document = newer
    }

    private fun SempProjectAgentState.showing(saveState: SempSaveState) = copy(
        sections = shown?.toSections() ?: sections,
        saveState = saveState,
        hasUnsavedInstructions = unsaved != null,
        refusedInstructions = refused,
    )
}

/** This text of a part as the server keeps it: trimmed, with `\n` at the end of each line. */
private fun String.kept(): String = replace("\r\n", "\n").replace('\r', '\n').trim()

private fun SempGuidanceSave.document(): SempGuidanceDocument = when (this) {
    is SempGuidanceSave.Saved -> document
    is SempGuidanceSave.Conflict -> current
}
