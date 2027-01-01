package cz.alldots.app.presentation

import cz.alldots.app.core.AppModuleKey
import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.SempTaskRule
import cz.alldots.app.domain.ItemTenants
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SempApproval
import cz.alldots.app.domain.SempApprovalCall
import cz.alldots.app.domain.SempApprovalDescription
import cz.alldots.app.domain.SempApprovalExecution
import cz.alldots.app.domain.SempApprovalRepository
import cz.alldots.app.domain.SempApprovalRisk
import cz.alldots.app.domain.SempApprovalSource
import cz.alldots.app.domain.SempApprovalStatus
import cz.alldots.app.domain.SempApprovalTenants
import cz.alldots.app.domain.SempApprovalsPage
import cz.alldots.app.domain.SempChange
import cz.alldots.app.domain.SempChangeKind
import cz.alldots.app.domain.SempChangeMarks
import cz.alldots.app.domain.SempContextRef
import cz.alldots.app.domain.SempDrift
import cz.alldots.app.domain.SempDriftChoice
import cz.alldots.app.domain.SempGuidance
import cz.alldots.app.domain.SempGuidanceDocument
import cz.alldots.app.domain.SempGuidanceSave
import cz.alldots.app.domain.SempHandoff
import cz.alldots.app.domain.SempHandoffOutcome
import cz.alldots.app.domain.SempMentionHit
import cz.alldots.app.domain.SempMessage
import cz.alldots.app.domain.SempMessageStatus
import cz.alldots.app.domain.SempMessagesPage
import cz.alldots.app.domain.SempProjectAgentRepository
import cz.alldots.app.domain.SempProjectRun
import cz.alldots.app.domain.SempProjectTask
import cz.alldots.app.domain.SempProjectTaskRepository
import cz.alldots.app.domain.SempRefInput
import cz.alldots.app.domain.SempRefKind
import cz.alldots.app.domain.SempRepository
import cz.alldots.app.domain.SempRevertResult
import cz.alldots.app.domain.SempReview
import cz.alldots.app.domain.SempRole
import cz.alldots.app.domain.SempRun
import cz.alldots.app.domain.SempRunRepository
import cz.alldots.app.domain.SempRunStatus
import cz.alldots.app.domain.SempRunStep
import cz.alldots.app.domain.SempRunStepKind
import cz.alldots.app.domain.SempRunStepState
import cz.alldots.app.domain.SempRunStepsPage
import cz.alldots.app.domain.SempRunTrigger
import cz.alldots.app.domain.SempSendReceipt
import cz.alldots.app.domain.SempSendRequest
import cz.alldots.app.domain.SempStatusReport
import cz.alldots.app.domain.SempStatusRepository
import cz.alldots.app.domain.SempStatusSummary
import cz.alldots.app.domain.SempStep
import cz.alldots.app.domain.SempStepApproval
import cz.alldots.app.domain.SempStepStatus
import cz.alldots.app.domain.SempTaskChange
import cz.alldots.app.domain.SempTaskDraft
import cz.alldots.app.domain.SempTaskTrigger
import cz.alldots.app.domain.SempTaskWrite
import cz.alldots.app.domain.SempThread
import cz.alldots.app.domain.SempThreadKind
import cz.alldots.app.domain.SempThreadRow
import cz.alldots.app.domain.SempThreadsPage
import cz.alldots.app.domain.SempThreadsQuery
import cz.alldots.app.domain.SempTickHeader
import cz.alldots.app.domain.SempToolGrant
import cz.alldots.app.domain.SempUpload
import cz.alldots.app.domain.Space
import cz.alldots.app.domain.Tenant
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.withContext
import kotlinx.datetime.Clock
import kotlinx.datetime.Instant

fun sempContent(): RepositoryResult.Content<Unit> = RepositoryResult.Content(Unit)

fun <T> sempFailure(kind: FailureKind = FailureKind.UNAVAILABLE): RepositoryResult<T> = RepositoryResult.Failure(kind)

fun sempThread(
    id: String = "t1",
    kind: SempThreadKind = SempThreadKind.CHAT,
    tick: SempTickHeader? = null,
    activeRunId: String? = null,
) = SempThread(id, kind, null, null, tick, activeRunId)

fun sempUser(id: String, text: String, at: String, context: List<SempContextRef> = emptyList()) = SempMessage(
    id = id,
    role = SempRole.USER,
    text = text,
    systemKey = null,
    context = context,
    replyToMessageId = null,
    attempt = 1,
    replaced = false,
    agentRunId = null,
    status = SempMessageStatus.DONE,
    createdAt = at,
    changes = emptyList(),
    steps = emptyList(),
    incomplete = false,
    error = null,
)

/** The system message that ends a hand-off to the space [spaceId]. */
fun sempHandoff(id: String, at: String, outcome: SempHandoffOutcome, spaceId: String) = sempUser(id, "", at).copy(
    role = SempRole.SYSTEM,
    text = null,
    systemKey = "handoff.outcome",
    handoff = SempHandoff(outcome, spaceId, "Rodina", "Trip", "r-$id"),
)

fun sempReply(
    id: String,
    replyTo: String,
    at: String,
    status: SempMessageStatus = SempMessageStatus.DONE,
    text: String? = "Done.",
    attempt: Int = 1,
    replaced: Boolean = false,
    runId: String? = null,
    steps: List<SempStep> = emptyList(),
    changes: List<SempChange> = emptyList(),
    incomplete: Boolean = false,
) = SempMessage(
    id = id,
    role = SempRole.ASSISTANT,
    text = text,
    systemKey = null,
    context = emptyList(),
    replyToMessageId = replyTo,
    attempt = attempt,
    replaced = replaced,
    agentRunId = runId,
    status = status,
    createdAt = at,
    changes = changes,
    steps = steps,
    incomplete = incomplete,
    error = null,
)

fun sempStep(
    status: SempStepStatus = SempStepStatus.OK,
    durationMs: Long = 400,
    approvalId: String? = null,
    approval: SempStepApproval? = null,
) = SempStep(status, durationMs, approvalId, approval)

fun sempChange(label: String? = "Send invoice", tenant: Tenant? = null) =
    SempChange("i1", "d1", SempChangeKind.UPDATED, label, "tasks", active = true, tenant = tenant)

fun sempChip(label: String = "Send invoice") = SempContextRef(SempRefKind.ITEM, "i1", "d1", "tasks", label, true)

fun sempConversationPage(vararg messages: SempMessage, next: String? = null) =
    RepositoryResult.Content(SempMessagesPage(messages.toList(), next))

fun sempApproval(
    id: String = "ap1",
    status: SempApprovalStatus = SempApprovalStatus.PENDING,
    execution: SempApprovalExecution = SempApprovalExecution.NOT_RUN,
) = SempApproval(
    id = id,
    toolName = "item.delete",
    risk = SempApprovalRisk.IRREVERSIBLE,
    requestedAt = "2026-10-21T13:24:00.000Z",
    description = SempApprovalDescription("approval.itemDelete", mapOf("itemName" to "Tax return")),
    call = SempApprovalCall("item.delete", listOf("itemId")),
    runId = "r1",
    projectName = "Finance",
    source = SempApprovalSource.CHAT,
    threadId = "t1",
    threadTitle = "Plan",
    heartbeatName = null,
    breaksLink = false,
    status = status,
    execution = execution,
    conflictKey = null,
)

/**
 * A scripted chat repository. Each [messages] call takes the next answer of [messageAnswers], then repeats the last
 * one; [send] takes the next of [sendAnswers] the same way. Calls are recorded. While [sendGate] is set, a send waits
 * for it.
 */
class FakeSempRepository(
    var threadsAnswer: RepositoryResult<SempThreadsPage> = RepositoryResult.Content(SempThreadsPage(emptyList(), null)),
    val threadAnswers: MutableMap<String, RepositoryResult<SempThread>> = mutableMapOf(),
    val messageAnswers: MutableList<RepositoryResult<SempMessagesPage>> = mutableListOf(),
    val sendAnswers: MutableList<RepositoryResult<SempSendReceipt>> = mutableListOf(),
) : SempRepository {
    val threadQueries = mutableListOf<SempThreadsQuery>()
    val messageCalls = mutableListOf<Pair<String, String?>>()
    val sent = mutableListOf<SempSendRequest>()
    val retries = mutableListOf<Pair<String, String>>()
    val regenerations = mutableListOf<Pair<String, String>>()
    var retryAnswer: RepositoryResult<Unit> = sempContent()
    var sendGate: CompletableDeferred<Unit>? = null

    val uploads = mutableListOf<Triple<String, String, Int>>()
    val uploadAnswers = mutableListOf<RepositoryResult<SempUpload>>()
    var uploadGate: CompletableDeferred<Unit>? = null
    val mentionQueries = mutableListOf<String>()
    var mentionAnswer: RepositoryResult<List<SempMentionHit>> = RepositoryResult.Content(emptyList())
    var reviewAnswer: RepositoryResult<SempReview>? = null

    /** The next review, or the next revert, waits for it and then answers what the server held when it was asked. */
    var holdNextReview: CompletableDeferred<Unit>? = null
    var holdNextRevert: CompletableDeferred<Unit>? = null

    /** Makes a held review or revert answer also after its caller was cancelled. */
    var answersLate = false

    /** Thrown instead of an answer by a review or a revert. */
    var reviewThrows: Exception? = null
    var revertThrows: Exception? = null
    var reviewCalls = 0
    val reverts = mutableListOf<String>()
    var revertAnswer: RepositoryResult<SempRevertResult> =
        RepositoryResult.Content(SempRevertResult("2026-10-21T14:00:00.000Z", listOf("i1"), emptyList()))

    /** While set, a thread read waits for it even after the caller was cancelled, like a late data layer. */
    var threadGate: CompletableDeferred<Unit>? = null
    private var messageIndex = 0
    private var sendIndex = 0

    /** The next list of threads waits for it and then answers what the server held when it was asked. */
    var holdNextThreads: CompletableDeferred<Unit>? = null

    override suspend fun threads(query: SempThreadsQuery): RepositoryResult<SempThreadsPage> {
        heldBack()?.let { return it }
        threadQueries += query
        val asked = threadsAnswer
        return holdNextThreads?.let { gate ->
            holdNextThreads = null
            gate.await()
            asked
        } ?: asked
    }

    override suspend fun thread(threadId: String): RepositoryResult<SempThread> {
        heldBack()?.let { return it }
        threadGate?.let { gate -> withContext(NonCancellable) { gate.await() } }
        return threadAnswers[threadId] ?: RepositoryResult.Content(sempThread(threadId))
    }

    override suspend fun messages(threadId: String, before: String?): RepositoryResult<SempMessagesPage> {
        heldBack()?.let { return it }
        messageCalls += threadId to before
        val answer = messageAnswers[minOf(messageIndex, messageAnswers.lastIndex)]
        messageIndex += 1
        return answer
    }

    override suspend fun send(request: SempSendRequest): RepositoryResult<SempSendReceipt> {
        heldBack()?.let { return it }
        sent += request
        sendGate?.await()
        val answer = sendAnswers[minOf(sendIndex, sendAnswers.lastIndex)]
        sendIndex += 1
        return answer
    }

    override suspend fun retry(threadId: String, messageId: String): RepositoryResult<Unit> {
        heldBack()?.let { return it }
        retries += threadId to messageId
        return retryAnswer
    }

    override suspend fun uploadFile(name: String, mimeType: String, bytes: ByteArray): RepositoryResult<SempUpload> {
        heldBack()?.let { return it }
        uploads += Triple(name, mimeType, bytes.size)
        uploadGate?.await()
        return uploadAnswers.removeFirstOrNull()
            ?: RepositoryResult.Content(SempUpload("file-item-${uploads.size}", "files-db"))
    }

    override suspend fun mentions(query: String): RepositoryResult<List<SempMentionHit>> {
        heldBack()?.let { return it }
        mentionQueries += query
        return mentionAnswer
    }

    override suspend fun review(messageId: String, itemId: String): RepositoryResult<SempReview> {
        heldBack()?.let { return it }
        reviewCalls += 1
        reviewThrows?.let { throw it }
        val asked = reviewAnswer ?: RepositoryResult.Failure(FailureKind.NOT_FOUND)
        holdNextReview?.let { gate ->
            holdNextReview = null
            held(gate)
        }
        return asked
    }

    override suspend fun revert(messageId: String): RepositoryResult<SempRevertResult> {
        heldBack()?.let { return it }
        reverts += messageId
        revertThrows?.let { throw it }
        val asked = revertAnswer
        holdNextRevert?.let { gate ->
            holdNextRevert = null
            held(gate)
        }
        return asked
    }

    private suspend fun held(gate: CompletableDeferred<Unit>) {
        if (answersLate) withContext(NonCancellable) { gate.await() } else gate.await()
    }

    override suspend fun regenerate(threadId: String, messageId: String): RepositoryResult<Unit> {
        heldBack()?.let { return it }
        regenerations += threadId to messageId
        return retryAnswer
    }
}

fun sempReceipt(threadId: String = "t1") = RepositoryResult.Content(SempSendReceipt(threadId, "m1", "m2"))

class FakeSempStatusRepository(
    var reportAnswer: RepositoryResult<SempStatusReport> =
        RepositoryResult.Content(SempStatusReport(0, emptyList(), emptyList(), emptyList())),
    var summaryAnswer: RepositoryResult<SempStatusSummary> =
        RepositoryResult.Content(SempStatusSummary(0, null, null, null)),
) : SempStatusRepository {
    var reportCalls = 0

    /** The next read waits until this completes before it answers; it takes it, so the reads after answer at once. */
    var holdNextReport: CompletableDeferred<Unit>? = null

    /** While set, a read throws it, an exception the repository did not expect, instead of answering. */
    var reportError: Exception? = null

    override suspend fun report(): RepositoryResult<SempStatusReport> {
        heldBack()?.let { return it }
        reportCalls += 1
        holdNextReport?.let { gate ->
            holdNextReport = null
            gate.await()
        }
        reportError?.let { throw it }
        return reportAnswer
    }

    override suspend fun summary(): RepositoryResult<SempStatusSummary> = heldBack() ?: summaryAnswer
}

class FakeSempRunRepository(
    var runAnswer: RepositoryResult<SempRun> = RepositoryResult.Content(sempRun()),
    var stepsAnswer: RepositoryResult<SempRunStepsPage> =
        RepositoryResult.Content(SempRunStepsPage(emptyList(), null, false)),
    var projectRunsAnswer: RepositoryResult<List<SempProjectRun>> = RepositoryResult.Content(emptyList()),
) : SempRunRepository {
    val runAnswers = mutableListOf<RepositoryResult<SempRun>>()
    val stepCalls = mutableListOf<Triple<String, String?, String?>>()
    val retried = mutableListOf<String>()
    var retryAnswer: RepositoryResult<Unit> = sempContent()
    var runCalls = 0

    override suspend fun run(runId: String, messageId: String?): RepositoryResult<SempRun> {
        heldBack()?.let { return it }
        val answer = runAnswers.getOrNull(runCalls) ?: runAnswers.lastOrNull() ?: runAnswer
        runCalls += 1
        return answer
    }

    override suspend fun steps(runId: String, messageId: String?, after: String?): RepositoryResult<SempRunStepsPage> {
        heldBack()?.let { return it }
        stepCalls += Triple(runId, messageId, after)
        return stepsAnswer
    }

    override suspend fun retry(runId: String): RepositoryResult<Unit> {
        heldBack()?.let { return it }
        retried += runId
        return retryAnswer
    }

    override suspend fun projectRuns(projectId: String): RepositoryResult<List<SempProjectRun>> =
        heldBack() ?: projectRunsAnswer
}

fun sempRun(status: SempRunStatus = SempRunStatus.DONE, trigger: SempRunTrigger = SempRunTrigger.USER) = SempRun(
    id = "r1",
    title = "Move the invoice",
    status = status,
    trigger = trigger,
    threadId = "t1",
    projectName = "Semp",
    startedAt = "2026-10-21T13:24:02.000Z",
    durationMs = 4_100,
    approvalCount = 0,
    pendingApprovalCount = 0,
    errorSummary = null,
    result = "The invoice is moved.",
    retriedByRunId = null,
    totalCostUsd = 0.021,
    costIsEstimate = false,
    usage = emptyList(),
)

fun sempRunStep(id: String, title: String = "Step $id") =
    SempRunStep(id, SempRunStepKind.TOOL, SempRunStepState.OK, "t", 300, title, "summary", null, null)

/** The spaces of the person, with the approval requests of each. */
class FakeSempSpaces(vararg spaces: Space) {
    var answer: RepositoryResult<List<Space>> = RepositoryResult.Content(spaces.toList())
    var reads = 0

    /** What the device tells when it finds a space gone. */
    val lost = MutableSharedFlow<String>()
    private val approvals = mutableMapOf<String, FakeSempApprovalRepository>()

    /** The spaces whose requests were asked for. */
    val asked: Set<String> get() = approvals.keys

    /** While set, the list is not answered. */
    var gate: CompletableDeferred<Unit>? = null

    suspend fun list(): RepositoryResult<List<Space>> {
        reads += 1
        val listed = answer
        gate?.await()
        return listed
    }

    fun approvalsOf(spaceId: String): FakeSempApprovalRepository =
        approvals.getOrPut(spaceId) { FakeSempApprovalRepository().apply { pending.clear() } }

    /** The person has the space [spaceId] no longer, and the device tells it. */
    suspend fun lose(spaceId: String) {
        answer = RepositoryResult.Content((answer as RepositoryResult.Content).value.filterNot { it.id == spaceId })
        lost.emit(spaceId)
    }
}

class FakeSempApprovalRepository : SempApprovalRepository {
    var pending = mutableListOf(sempApproval())
    var decided = mutableListOf<SempApproval>()
    var listAnswer: RepositoryResult<SempApprovalsPage>? = null
    var countAnswer: RepositoryResult<Int>? = null
    var decideGate: CompletableDeferred<Unit>? = null
    var decideAnswer: RepositoryResult<SempApproval> =
        RepositoryResult.Content(
            sempApproval(status = SempApprovalStatus.APPROVED, execution = SempApprovalExecution.QUEUED),
        )
    val getAnswers = mutableListOf<RepositoryResult<SempApproval>>()
    var getCalls = 0

    /** The next read of one request waits for it before it answers. */
    var holdNextGet: CompletableDeferred<Unit>? = null
    val decisions = mutableListOf<Pair<String, Boolean>>()
    val listCalls = mutableListOf<Pair<Boolean, String?>>()
    var listDelay = 0L

    /** The next list, or count, waits for it and then answers what the server held when it was asked. */
    var holdNextList: CompletableDeferred<Unit>? = null
    var holdNextCount: CompletableDeferred<Unit>? = null

    override suspend fun list(pending: Boolean, cursor: String?): RepositoryResult<SempApprovalsPage> {
        heldBack()?.let { return it }
        listCalls += pending to cursor
        return holdNextList?.let { gate ->
            holdNextList = null
            val asked = answer(pending)
            gate.await()
            asked
        } ?: run {
            delay(listDelay)
            answer(pending)
        }
    }

    private fun answer(pending: Boolean): RepositoryResult<SempApprovalsPage> = listAnswer
        ?: RepositoryResult.Content(SempApprovalsPage((if (pending) this.pending else decided).toList(), null))

    override suspend fun pendingCount(): RepositoryResult<Int> {
        heldBack()?.let { return it }
        val asked = pending.size
        holdNextCount?.let { gate ->
            holdNextCount = null
            gate.await()
        }
        return countAnswer ?: RepositoryResult.Content(asked)
    }

    override suspend fun get(approvalId: String): RepositoryResult<SempApproval> {
        heldBack()?.let { return it }
        val answer = getAnswers.getOrNull(getCalls) ?: getAnswers.lastOrNull()
            ?: RepositoryResult.Content(pending.first { it.id == approvalId })
        getCalls += 1
        holdNextGet?.let { gate ->
            holdNextGet = null
            gate.await()
        }
        return answer
    }

    override suspend fun current(approvalId: String): RepositoryResult<SempApproval> = heldBack() ?: get(approvalId)

    override suspend fun decide(approvalId: String, approve: Boolean): RepositoryResult<SempApproval> {
        heldBack()?.let { return it }
        decisions += approvalId to approve
        decideGate?.await()
        return decideAnswer
    }
}

@Suppress("LongParameterList") // Every field of a task a test names.
fun sempTask(
    id: String,
    name: String = "Task $id",
    enabled: Boolean = true,
    thread: String? = "th-$id",
    task: String = "Do $id",
    rule: SempTaskRule? = SempTaskRule.DailyTime("08:30"),
    label: String = "Daily",
    onEvent: Boolean = false,
) = SempProjectTask(
    id = id,
    name = name,
    ruleLabel = label,
    enabled = enabled,
    threadId = thread,
    lastAt = "2026-10-21T08:30:00.000Z",
    lastFailed = false,
    lastWaiting = false,
    lastErrorSummary = null,
    task = task,
    rule = rule,
    onEvent = onEvent,
)

fun SempSections.text(section: SempSection): String = when (section) {
    SempSection.PURPOSE -> purpose
    SempSection.ALLOWED -> allowed
    SempSection.NOT_ALLOWED -> notAllowed
    SempSection.GENERAL -> general
}

/** Leaves the field of [section] with [text] typed over [from], which is what the page shows unless a test says so. */
fun SempProjectAgentViewModel.leave(
    section: SempSection,
    text: String,
    from: String = state.value.sections.text(section),
) = onAction(SempProjectAgentAction.SaveSection(section, from, text))

class FakeSempProjectAgentRepository : SempProjectAgentRepository, SempProjectTaskRepository {
    var guidanceAnswer: RepositoryResult<SempGuidanceDocument> =
        RepositoryResult.Content(SempGuidanceDocument(SempGuidance("Help", "- read", "", "Czech"), "v1"))
    var saveAnswer: RepositoryResult<SempGuidanceSave>? = null

    /** The answers of the next saves, before [saveAnswer]; each save waits for its own. */
    val heldSaves = ArrayDeque<CompletableDeferred<RepositoryResult<SempGuidanceSave>>>()
    var driftAnswer: RepositoryResult<SempDrift> = RepositoryResult.Content(SempDrift("v1", emptyList()))
    var resolveAnswer: RepositoryResult<SempGuidanceSave>? = null

    /** Holds the answer to a finding until it completes. */
    var resolveGate: CompletableDeferred<Unit>? = null
    var grantsAnswer: RepositoryResult<List<SempToolGrant>> = RepositoryResult.Content(emptyList())
    var tasksAnswer: RepositoryResult<List<SempProjectTask>> = RepositoryResult.Content(emptyList())
    var writeAnswer: RepositoryResult<Unit> = sempContent()

    /** The answers of the next writes of a switch, before [writeAnswer]; each write waits for its own. */
    val heldWrites = ArrayDeque<CompletableDeferred<RepositoryResult<Unit>>>()
    var runAnswer: RepositoryResult<SempTaskTrigger> = RepositoryResult.Content(SempTaskTrigger.STARTED)
    val saves = mutableListOf<Pair<SempGuidance, String?>>()
    val resolutions = mutableListOf<Triple<String, SempDriftChoice, String?>>()
    var proposalAnswer: RepositoryResult<SempGuidanceDocument>? = null

    /** Holds the answer to a proposal until it completes. */
    var proposalGate: CompletableDeferred<Unit>? = null
    val proposalAnswers = mutableListOf<Boolean>()
    val grantWrites = mutableListOf<Triple<String, String, Boolean>>()
    val taskWrites = mutableListOf<Pair<String, Boolean>>()
    val ran = mutableListOf<String>()

    /** Answers a new task as the draft says when it is `null`. */
    var createAnswer: RepositoryResult<SempTaskWrite<SempProjectTask>>? = null
    var editAnswer: RepositoryResult<SempTaskWrite<Unit>> = RepositoryResult.Content(SempTaskWrite.Done(Unit))
    val created = mutableListOf<Pair<String, SempTaskDraft>>()
    val edited = mutableListOf<Pair<String, SempTaskChange>>()

    /** How often the tools were asked for, which only the owner of a space may. */
    var grantReads = 0

    /** Runs before the tools are answered, for a refusal the server also tells the access of the space. */
    var onGrants: () -> Unit = {}

    /** Runs before a run on request is answered, for a refusal the server also tells the access of the space. */
    var onRunTask: () -> Unit = {}

    override suspend fun projectName(projectId: String): RepositoryResult<String?> =
        heldBack() ?: RepositoryResult.Content("Alldots iOS")

    override suspend fun guidance(projectId: String) = heldBack() ?: guidanceAnswer

    override suspend fun saveGuidance(
        projectId: String,
        guidance: SempGuidance,
        expectedUpdatedAt: String?,
    ): RepositoryResult<SempGuidanceSave> {
        heldBack()?.let { return it }
        saves += guidance to expectedUpdatedAt
        return heldSaves.removeFirstOrNull()?.await() ?: saveAnswer ?: RepositoryResult.Content(
            SempGuidanceSave.Saved(SempGuidanceDocument(guidance, "v${saves.size + 1}")),
        )
    }

    override suspend fun answerProposal(projectId: String, accept: Boolean): RepositoryResult<SempGuidanceDocument> {
        heldBack()?.let { return it }
        proposalAnswers += accept
        proposalGate?.await()
        return proposalAnswer ?: guidanceAnswer
    }

    override suspend fun drift(projectId: String) = heldBack() ?: driftAnswer

    override suspend fun resolveDrift(
        projectId: String,
        findingId: String,
        choice: SempDriftChoice,
        expectedGuidanceUpdatedAt: String?,
    ): RepositoryResult<SempGuidanceSave> {
        heldBack()?.let { return it }
        resolutions += Triple(findingId, choice, expectedGuidanceUpdatedAt)
        resolveGate?.await()
        return resolveAnswer ?: RepositoryResult.Content(
            SempGuidanceSave.Saved(SempGuidanceDocument(SempGuidance("Help", "- read\n- tasks", "", "Czech"), "v9")),
        )
    }

    override suspend fun grants(projectId: String): RepositoryResult<List<SempToolGrant>> {
        heldBack()?.let { return it }
        grantReads += 1
        onGrants()
        return grantsAnswer
    }

    override suspend fun setGrant(projectId: String, registrationId: String, granted: Boolean): RepositoryResult<Unit> {
        heldBack()?.let { return it }
        grantWrites += Triple(projectId, registrationId, granted)
        return heldWrites.removeFirstOrNull()?.await() ?: writeAnswer
    }

    /** Runs before the tasks are answered, to hold the rest of a load. */
    var beforeTasks: suspend () -> Unit = {}

    override suspend fun tasks(projectId: String): RepositoryResult<List<SempProjectTask>> {
        heldBack()?.let { return it }
        beforeTasks()
        return tasksAnswer
    }

    override suspend fun setTaskEnabled(taskId: String, enabled: Boolean): RepositoryResult<Unit> {
        heldBack()?.let { return it }
        taskWrites += taskId to enabled
        return heldWrites.removeFirstOrNull()?.await() ?: writeAnswer
    }

    override suspend fun runTask(taskId: String): RepositoryResult<SempTaskTrigger> {
        heldBack()?.let { return it }
        ran += taskId
        onRunTask()
        return runAnswer
    }

    override suspend fun createTask(
        projectId: String,
        draft: SempTaskDraft,
    ): RepositoryResult<SempTaskWrite<SempProjectTask>> {
        heldBack()?.let { return it }
        created += projectId to draft
        return createAnswer ?: RepositoryResult.Content(
            SempTaskWrite.Done(sempTask("new", name = draft.name, task = draft.task, rule = draft.rule)),
        )
    }

    override suspend fun editTask(taskId: String, change: SempTaskChange): RepositoryResult<SempTaskWrite<Unit>> {
        heldBack()?.let { return it }
        edited += taskId to change
        return editAnswer
    }
}

fun sempThreadRow(id: String, kind: SempThreadKind = SempThreadKind.CHAT, title: String? = "Plan") = SempThreadRow(
    id = id,
    kind = kind,
    title = title,
    preview = null,
    lastActivityAt = "2026-10-21T13:21:00.000Z",
    hasPendingApproval = false,
    projectName = null,
    subjectInboxItemId = null,
)

fun sempRefItem(id: String = "i1") = SempRefInput(SempRefKind.ITEM, id, "d1")

/** What the bubble and the chats of a window share, for the one signed in on [TestDevice]. */
fun sempSession(sessionChanges: Flow<*> = emptyFlow<Unit>()) = SempSession({ TestDevice.signedIn }, sessionChanges)

/** The references of what is staged now. */
fun SempSession.refs(): List<SempRefInput> = opened().value.staged.map { it.ref }

fun sempFactory(
    chats: FakeSempRepository = FakeSempRepository(),
    status: FakeSempStatusRepository = FakeSempStatusRepository(),
    runs: FakeSempRunRepository = FakeSempRunRepository(),
    approvals: FakeSempApprovalRepository = FakeSempApprovalRepository(),
    agent: FakeSempProjectAgentRepository = FakeSempProjectAgentRepository(),
    session: SempSession = sempSession(),
    enabledAppModules: Flow<Set<AppModuleKey>> = emptyFlow(),
    changes: Flow<Unit> = emptyFlow(),
    spaces: FakeSempSpaces = FakeSempSpaces(),
    approvalChanges: Flow<Unit> = emptyFlow(),
    now: () -> Instant = { Clock.System.now() },
    tenants: ItemTenants = ItemTenants(),
    changeMarks: SempChangeMarks = SempChangeMarks(),
) = SempViewModelFactory(
    chats,
    status,
    runs,
    SempApprovalTenants(approvals, spaces::list, refreshSpace = {}, spaces::approvalsOf),
    agent,
    session,
    enabledAppModules,
    changes,
    spaces::list,
    spaces.lost,
    approvalChanges,
    now,
    tenants,
    changeMarks = changeMarks,
)

/** Makes the page of a project's agent and of a run; [space] for the agent of a space's project. */
fun sempAgentFactory(
    agent: FakeSempProjectAgentRepository = FakeSempProjectAgentRepository(),
    runs: FakeSempRunRepository = FakeSempRunRepository(),
    space: SempSpace? = null,
) = SempProjectAgentViewModelFactory(agent, agent, runs, space)
