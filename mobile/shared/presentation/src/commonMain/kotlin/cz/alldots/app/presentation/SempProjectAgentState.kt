package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.SempDatabaseAccess
import cz.alldots.app.core.SempServerSync
import cz.alldots.app.core.SempTaskField
import cz.alldots.app.core.SempTaskRule
import cz.alldots.app.domain.sempTaskCanRun

enum class SempAgentPhase { LOADING, READY, ERROR }

/**
 * Where the saving of the instructions stands. [CONFLICT] is a save that met newer instructions: they are on the page,
 * and what was typed gave way to them where they changed the same part.
 */
enum class SempSaveState { IDLE, SAVING, SAVED, FAILED, CONFLICT }

/** The four parts of the project's instructions (AGENT.md). */
enum class SempSection { PURPOSE, ALLOWED, NOT_ALLOWED, GENERAL }

data class SempSections(val purpose: String, val allowed: String, val notAllowed: String, val general: String)

enum class SempFindingKind { PERMISSION, BEHAVIOR }

/**
 * Something Semp does, or is told, that the instructions do not agree with. [canAllow] and [canForbid] say which
 * answers add a line to the instructions; every finding can be [dismissed][SempProjectAgentAction.ResolveDrift].
 */
data class SempFinding(
    val id: String,
    val kind: SempFindingKind,
    val claim: String,
    val blocking: Boolean,
    val canAllow: Boolean,
    val canForbid: Boolean,
)

/** The instructions waiting to be accepted or discarded, as one Markdown text. */
data class SempProposedText(val text: String, val savedByName: String?)

data class SempToolRow(
    val registrationId: String,
    val label: String,
    val requiresApproval: Boolean,
    val granted: Boolean,
)

/**
 * How a space is connected to a tool server. [url] is `null` for one that is not reached over the network; [busy] while
 * its tools are being read or it is being disconnected.
 */
data class SempServerConnection(val url: String?, val sync: SempServerSync, val busy: Boolean = false)

/** A tool server with its tools. [connection] is set for a server of a space, which its owner syncs and disconnects. */
data class SempToolServer(
    val id: String,
    val name: String,
    val online: Boolean,
    val tools: List<SempToolRow>,
    val connection: SempServerConnection? = null,
)

/** A database of the space with what the agent may do with it. */
data class SempDatabaseRow(val id: String, val name: String, val access: SempDatabaseAccess)

/** A tool server of the person's own that they can connect to the space. */
data class SempServerOption(val id: String, val name: String, val url: String?)

/** Why connecting a server failed: it is one that cannot be copied into a space, or any other reason. */
enum class SempConnectFailure { NOT_COPYABLE, FAILED }

/** The choice of a server to connect to the space. [connectingId] is the one being connected. */
data class SempServerChoice(
    val phase: ChoicesPhase = ChoicesPhase.LOADING,
    val servers: List<SempServerOption> = emptyList(),
    val connectingId: String? = null,
    val failure: SempConnectFailure? = null,
)

/** Running a task on request: [STARTED] once the server took it, [ALREADY_RUNNING] when it refused a second run. */
enum class SempTaskStart { IDLE, STARTING, STARTED, ALREADY_RUNNING }

/**
 * An automatic task of the project. [lastErrorSummary] is the server's text when the last run failed; [rule] is `null`
 * for a kind the app only names. [canRun] is `false` for a task that is off or that an event starts, which the server
 * does not run on request.
 */
data class SempTaskRow(
    val id: String,
    val name: String,
    val ruleLabel: String,
    val enabled: Boolean,
    val threadId: String?,
    val lastAt: String?,
    val lastFailed: Boolean,
    val lastWaiting: Boolean,
    val lastErrorSummary: String?,
    val task: String,
    val rule: SempTaskRule?,
    val onEvent: Boolean,
    val start: SempTaskStart = SempTaskStart.IDLE,
) {
    val canRun: Boolean get() = sempTaskCanRun(enabled, onEvent)
}

/**
 * The form of an automatic task: a new one when [taskId] is `null`. The person's text stays in the form while
 * [saving] and after a refusal; [refusal] is the field the server refused, [failed] any other failure. [rule] is
 * `null` for a kind the app does not edit, which [ruleLabel] names.
 */
data class SempTaskForm(
    val taskId: String?,
    val name: String,
    val task: String,
    val rule: SempTaskRule?,
    val ruleLabel: String,
    val saving: Boolean = false,
    val refusal: SempTaskField? = null,
    val failed: Boolean = false,
)

/**
 * One run of the project's agent; [messageId] is set for one answer of a chat run and [costUsd] is `null` in a space.
 */
data class SempAgentRunRow(
    val id: String,
    val runId: String,
    val messageId: String?,
    val title: String,
    val trigger: SempRunTriggerKind,
    val startedAt: String,
    val durationMs: Long?,
    val costUsd: Double?,
    val display: SempRunDisplay,
    val errorSummary: String?,
)

/**
 * The page of a project's agent. [sections] are the instructions as the person wrote them here, saved or not, else as the
 * server has them. [hasUnsavedInstructions] tells that the server lacks something of them. [refusedInstructions] are the
 * parts written here that newer instructions took the place of; each is kept until it is written again. [canEdit] says
 * whether the person may edit the instructions and the automatic tasks and decide a finding, [canManage] whether they
 * manage the tools; [inSpace] marks the agent of a space's project, whose owner also manages its [databases] and the
 * connections of its [servers], none of which is in the state without [canManage]. What the person typed outlasts the
 * right to edit: an open [form] stays until they close it, and instructions that were not saved stay in [sections] with
 * [SempSaveState.FAILED], so that both can be copied.
 */
data class SempProjectAgentState(
    val phase: SempAgentPhase = SempAgentPhase.LOADING,
    val failure: FailureKind? = null,
    val projectName: String? = null,
    val sections: SempSections = SempSections("", "", "", ""),
    val saveState: SempSaveState = SempSaveState.IDLE,
    val finding: SempFinding? = null,
    val inSpace: Boolean = false,
    val canEdit: Boolean = true,
    val canManage: Boolean = true,
    val servers: List<SempToolServer> = emptyList(),
    val choice: SempServerChoice? = null,
    val databases: List<SempDatabaseRow> = emptyList(),
    val form: SempTaskForm? = null,
    val tasks: List<SempTaskRow> = emptyList(),
    val runs: List<SempAgentRunRow> = emptyList(),
    val partialFailure: Boolean = false,
    val changeFailed: Boolean = false,
    val hasUnsavedInstructions: Boolean = false,
    val refusedInstructions: Map<SempSection, String> = emptyMap(),
    /** What others proposed for the instructions; only in the person's own project, while they may edit. */
    val proposed: SempProposedText? = null,
    /** While the proposal is being accepted or discarded. */
    val answeringProposal: Boolean = false,
) {
    /**
     * An answer that adds its line gives the instructions a new version, so the finding is not answered while a write
     * runs or typed instructions wait to be saved over the current one.
     */
    val canAnswerFinding: Boolean
        get() = canEdit && finding != null && saveState != SempSaveState.SAVING && saveState != SempSaveState.FAILED
}

enum class SempDriftAnswer { ALLOW, FORBID, DISMISS }

sealed interface SempProjectAgentAction {
    /** What a person does who may edit the agent ([SempProjectAgentState.canEdit]). */
    sealed interface Edit : SempProjectAgentAction

    /** What a person does who manages the agent's tools ([SempProjectAgentState.canManage]). */
    sealed interface Manage : SempProjectAgentAction

    data object Retry : SempProjectAgentAction

    /**
     * Leaves the field of [section] with [text] in it. [from] is the text the field showed when the person began to
     * change it: when the section holds another one by now, a changed [text] gives way to that one.
     */
    data class SaveSection(val section: SempSection, val from: String, val text: String) : Edit

    data object RetrySave : Edit

    /** Takes what is proposed as the instructions; it replaces all four parts. */
    data object AcceptProposal : Edit

    data object DiscardProposal : Edit

    data class ResolveDrift(val answer: SempDriftAnswer) : Edit

    data class SetTask(val taskId: String, val enabled: Boolean) : Edit

    data class RunTask(val taskId: String) : Edit

    /** Opens the form of the task [taskId], or of a new one. */
    data class OpenTaskForm(val taskId: String?) : Edit

    /** Saves the open form. [rule] is ignored for a task whose rule the app does not edit. */
    data class SaveTaskForm(val name: String, val task: String, val rule: SempTaskRule?) : Edit

    data class SetTool(val registrationId: String, val granted: Boolean) : Manage

    data class SetDatabase(val databaseId: String, val access: SempDatabaseAccess) : Manage

    data class SyncServer(val serverId: String) : Manage

    data class DisconnectServer(val serverId: String) : Manage

    /** Opens the choice of the person's own servers. */
    data object ChooseServer : Manage

    data object CloseServerChoice : Manage

    data class ConnectServer(val ownServerId: String) : Manage

    /** Closes the form; ignored while it is being saved. */
    data object CloseTaskForm : SempProjectAgentAction

    data class OpenTask(val taskId: String) : SempProjectAgentAction

    data class OpenRun(val rowId: String) : SempProjectAgentAction

    data object DismissFailure : SempProjectAgentAction
}

sealed interface SempProjectAgentEffect {
    data class OpenThread(val threadId: String) : SempProjectAgentEffect

    data class OpenRun(val runId: String, val messageId: String?) : SempProjectAgentEffect
}
