package cz.alldots.app.presentation

import androidx.lifecycle.viewModelScope
import cz.alldots.app.domain.FindSempMentions
import cz.alldots.app.domain.ItemTenants
import cz.alldots.app.domain.LoadOlderSempMessages
import cz.alldots.app.domain.LoadSempRunSteps
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SempChangeMarks
import cz.alldots.app.domain.UploadSempFile
import cz.alldots.app.domain.note.NotePageInfo
import cz.alldots.app.domain.spaceId
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.flow.launchIn
import kotlinx.coroutines.flow.onEach
import kotlinx.coroutines.launch
import kotlinx.datetime.Instant

/** Where a chat opens and what it already knows about the thread, as the screen that opened it knows it. */
internal class SempThreadOrigin(
    val start: SempThreadStart,
    val threadId: String?,
    val inboxItemId: String?,
    val subject: SempSubject?,
)

/** What the message being written reads and writes. */
internal class SempComposeCases(val upload: UploadSempFile, val mentions: FindSempMentions)

/** What a chat reads and writes besides the thread itself. */
@Suppress("LongParameterList") // What a chat reads and writes, one part each.
internal class SempThreadServices(
    val reader: SempThreadReader,
    val send: SempSendCases,
    val older: LoadOlderSempMessages,
    val steps: LoadSempRunSteps,
    val approvals: SempApprovalFlow,
    val compose: SempComposeCases,
    val now: () -> Instant,
    val pageInfo: suspend (itemId: String, spaceId: String?) -> RepositoryResult<NotePageInfo>,
)

private const val PAGES_DATABASE = "pages"

private fun initialData(origin: SempThreadOrigin) = SempThreadData(
    type = if (origin.start == SempThreadStart.ITEM) SempThreadType.ITEM else SempThreadType.CHAT,
    subject = origin.subject,
)

/**
 * A conversation with Semp: the latest chat, a new one, a given thread, the thread of an Inbox item, or the thread of
 * an automatic task. A message goes out as a local entry that shows as sending until the server has it, or as failed
 * with a retry; the reply is made by the server in the background, so the screen asks again, sooner at first, until
 * the reply is there. The server does not stream.
 *
 * A message that ends a hand-off opens its run in the space it worked in, as long as the person has that space: one
 * [lostSpaces] names, or one the spaces no longer list, opens nothing.
 */
class SempThreadViewModel internal constructor(
    private val origin: SempThreadOrigin,
    private val session: SempSession,
    private val services: SempThreadServices,
    lostSpaces: Flow<String> = emptyFlow(),
    private val tenants: ItemTenants = ItemTenants(),
    private val changeMarks: SempChangeMarks = SempChangeMarks(),
) : ScreenViewModel<SempThreadState, SempThreadAction, SempThreadEffect>(initialData(origin).render()) {
    private val store = SempThreadStore(viewModelScope, initialData(origin)) { next -> update { next } }
    private val loader = SempThreadLoader(store, services.reader, services.older, services.now)
    private val sender = SempThreadSender(store, loader, session, origin.inboxItemId, services.send)
    private val details = SempThreadDetails(store, loader, services.steps, services.approvals)
    private val files = SempThreadFiles(store, services.compose.upload)
    private val mentions = SempThreadMentions(store, services.compose.mentions)
    private var loadJob: Job? = null

    init {
        session.attachments.onEach { store.change { copy(attachments = it) } }.launchIn(viewModelScope)
        session.closed.onEach { store.change { copy(closedNotices = it) } }.launchIn(viewModelScope)
        lostSpaces.onEach(loader::lose).launchIn(viewModelScope)
        services.send.reverts.notices.onEach(sender::reverted).launchIn(viewModelScope)
        load()
    }

    @Suppress("CyclomaticComplexMethod") // One branch per action.
    override fun onAction(action: SempThreadAction) {
        if (isClosed) return
        when (action) {
            SempThreadAction.Retry -> load()
            SempThreadAction.Refresh -> loader.refreshNow()
            is SempThreadAction.Send -> if (sender.send(action.text, action.mentions)) mentions.hide()
            is SempThreadAction.Compose -> mentions.compose(action.text, action.caret, action.mentions)
            SempThreadAction.CloseMentions -> mentions.close()
            is SempThreadAction.AttachFile -> files.attach(action.name, action.mimeType, action.base64)
            is SempThreadAction.RetryFile -> files.retry(action.key)
            is SempThreadAction.Revert -> sender.revert(action.messageId)
            is SempThreadAction.ResolveUnsent -> sender.resolveUnsent(action.id, action.retry)
            is SempThreadAction.AskAgain -> sender.reply(action.messageId, action.regenerate)
            is SempThreadAction.ToggleRun -> details.toggleRun(action.messageId)
            is SempThreadAction.Decide -> details.decide(action.approvalId, action.approve)
            SempThreadAction.LoadOlder -> loader.loadOlder()
            SempThreadAction.RunAgain -> sender.runAgain()
            is SempThreadAction.Dismiss -> dismiss(action)
            is SempThreadAction.Open -> open(action)
        }
    }

    private fun dismiss(action: SempThreadAction.Dismiss) = when (action) {
        SempThreadAction.Dismiss.Notice -> store.data.summary?.bannerProblemId?.let(session::closeNotice) ?: Unit
        SempThreadAction.Dismiss.Failure -> store.change { copy(actionFailed = false, actionFailure = null) }
        is SempThreadAction.Dismiss.Attachment -> session.unstage(setOf(action.key))
        is SempThreadAction.Dismiss.File -> files.remove(action.key)
    }

    private fun open(action: SempThreadAction.Open) {
        val effect = when (action) {
            is SempThreadAction.Open.Run -> SempThreadEffect.OpenRun(action.runId, action.messageId)
            is SempThreadAction.Open.HandoffRun -> handoffRun(action.messageId)
            is SempThreadAction.Open.Change -> openItem(action.itemId, action.databaseKey)
            is SempThreadAction.Open.Review -> review(action)
            SempThreadAction.Open.Approvals -> SempThreadEffect.OpenApprovals
            SempThreadAction.Open.Status -> SempThreadEffect.OpenStatus
            SempThreadAction.Open.History -> SempThreadEffect.OpenHistory
            SempThreadAction.Open.NewChat -> SempThreadEffect.OpenNewChat
        }
        effect?.let(::emit)
    }

    /** The effect of a subpage waits for the pages above it, so the app can open them on the way. */
    private fun review(action: SempThreadAction.Open.Review): SempThreadEffect? {
        changeMarks.show(action.messageId, action.itemId)
        val show = SempThreadEffect.ShowChanges(action.itemId, action.databaseKey, action.spaceId)
        if (action.databaseKey != PAGES_DATABASE) return show
        viewModelScope.launch {
            val info = services.pageInfo(action.itemId, action.spaceId)
            val path = (info as? RepositoryResult.Content)?.value?.path.orEmpty()
            emit(show.copy(above = path.toPath().dropLast(1)))
        }
        return null
    }

    /** The item in the space its change names, else in the one the window knows it to be in. */
    private fun openItem(itemId: String, databaseKey: String?): SempThreadEffect.OpenItem {
        val card = state.value.entries.asSequence().flatMap { it.changes }.firstOrNull { it.itemId == itemId }
        return SempThreadEffect.OpenItem(itemId, databaseKey, card?.spaceId ?: tenants.of(itemId).spaceId)
    }

    private fun handoffRun(messageId: String): SempThreadEffect? =
        state.value.entries.firstOrNull { it.id == messageId }?.handoff?.takeIf { it.canOpenRun }
            ?.let { SempThreadEffect.OpenRun(it.runId, messageId = null, spaceId = it.spaceId) }

    private fun load() {
        loadJob?.cancel()
        loader.stopPolling()
        store.change { copy(phase = SempThreadPhase.LOADING, failure = null) }
        loadJob = viewModelScope.launch {
            val read = loader.startRead()
            val opened = services.reader.open(origin.start, origin.threadId, origin.inboxItemId)
            currentCoroutineContext().ensureActive()
            when (opened) {
                is SempOpened.Found -> {
                    loader.adopt(opened.conversation, read)
                    if (origin.start == SempThreadStart.LATEST) loader.notice()
                }
                SempOpened.Empty -> store.change { copy(phase = SempThreadPhase.READY) }
                is SempOpened.Failed -> store.change { copy(phase = SempThreadPhase.ERROR, failure = opened.kind) }
            }
        }
    }
}
