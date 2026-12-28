package cz.alldots.app.presentation

import cz.alldots.app.domain.SempHandoff
import cz.alldots.app.domain.SempHandoffOutcome

enum class SempHandoffState { DONE, FAILED }

/**
 * How the work Semp handed off to the space [spaceId] ended. The names are the ones the server knew then, `null` for
 * none. [result] is the Markdown a finished run answered, `null` when it answered nothing, and [errorCode] the
 * server's closed code of why a run failed. [canOpenRun] is `false` once the person no longer has the space.
 */
data class SempHandoffCard(
    val state: SempHandoffState,
    val spaceId: String,
    val spaceName: String?,
    val projectName: String?,
    val runId: String,
    val result: String?,
    val errorCode: String?,
    val canOpenRun: Boolean,
)

/** A run whose space is not known to be gone can be opened; its page shows what the server answers. */
internal fun SempHandoff.toCard(spaces: Map<String, Boolean>) = SempHandoffCard(
    state = when (outcome) {
        is SempHandoffOutcome.Done -> SempHandoffState.DONE
        is SempHandoffOutcome.Failed -> SempHandoffState.FAILED
    },
    spaceId = spaceId,
    spaceName = spaceName,
    projectName = projectName,
    runId = runId,
    result = (outcome as? SempHandoffOutcome.Done)?.result,
    errorCode = (outcome as? SempHandoffOutcome.Failed)?.errorCode,
    canOpenRun = spaces[spaceId] != false,
)
