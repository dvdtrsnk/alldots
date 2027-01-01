package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.RegenerateSempReply
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.RetrySempReply
import cz.alldots.app.domain.RevertSempChanges
import cz.alldots.app.domain.SempMentionText
import cz.alldots.app.domain.SempProjectTaskRepository
import cz.alldots.app.domain.SempRefInput
import cz.alldots.app.domain.SempRefKind
import cz.alldots.app.domain.SempRevertNotice
import cz.alldots.app.domain.SempReverts
import cz.alldots.app.domain.SempSendRequest
import cz.alldots.app.domain.SempTaskTrigger
import cz.alldots.app.domain.SendSempMessage
import cz.alldots.app.domain.WrittenForKey
import cz.alldots.app.domain.sempMessageRefs
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch

private const val FILES_DATABASE_KEY = "files"

/**
 * What goes from the chat to the server: a message of the person, asking for a reply again, and running an automatic
 * task now. A message is a local entry first; it stays "sending" until the server has it and is read back, and it is
 * "failed" with a retry when the server did not take it.
 */
internal class SempThreadSender(
    private val store: SempThreadStore,
    private val loader: SempThreadLoader,
    private val session: SempScreenSession,
    private val inboxItemId: String?,
    private val cases: SempSendCases,
) {
    private var counter = 0
    private val jobs = mutableMapOf<String, Job>()

    /** Returns whether the message went out; one with an attached file not uploaded, or with nothing to say, does not. */
    fun send(text: String, mentions: List<SempDraftMention>): Boolean {
        val local = outgoing(text, mentions) ?: return false
        val sent = store.data.files.filter { it.upload != null }.map { it.key }.toSet()
        store.change { copy(locals = locals + local, files = this.files.filterNot { it.key in sent }) }
        deliver(local)
        return true
    }

    /** The message as it would go now, or `null` when it cannot. */
    private fun outgoing(text: String, mentions: List<SempDraftMention>): SempLocalMessage? {
        // The sign-in may have ended in another window, which nothing has told this chat yet.
        val kept = session.value.also(store::take)
        val data = store.data
        val chat = data.type == SempThreadType.CHAT
        val files = if (chat) data.files else emptyList()
        val uploaded = files.mapNotNull { file -> file.upload?.let { file to it } }
        val staged = if (chat) kept.staged else emptyList()
        val empty = text.isBlank() && !data.hasSendables
        if (empty || data.sendBlocked) return null
        val refs = staged.map { it.ref } +
            uploaded.map { (_, upload) -> SempRefInput(SempRefKind.ITEM, upload.itemId, upload.databaseId) }
        // Only a chat takes objects.
        val named = if (chat) mentions else emptyList()
        val mentioned = named.map { SempRefInput(SempRefKind.ITEM, it.itemId, it.databaseId) }
        return sempMessageRefs(refs, mentioned)?.let { fitting ->
            val chips = uploaded.map { (file, upload) ->
                SempChip(SempTargetKind.FILE, file.name, true, upload.itemId, FILES_DATABASE_KEY)
            }
            localMessage("local-${counter++}", SempMentionText.encode(text, mentions.map { it.toSpan() }), fitting)
                .copy(attachments = staged.map { it.attachment }, files = chips)
        }
    }

    /** Takes back what the reply [messageId] changed. */
    fun revert(messageId: String) {
        val threadId = store.data.threadId ?: return
        if (messageId in store.data.reverting) return
        store.change { copy(reverting = reverting + messageId, actionFailed = false, actionFailure = null) }
        store.scope.launch {
            val result = guarded { cases.revert(messageId) }
            currentCoroutineContext().ensureActive()
            if (result is RepositoryResult.Content) {
                val notice = result.value.notice(messageId)
                store.change { copy(reverting = reverting - messageId).took(notice) }
                loader.reload(threadId)
            } else {
                val kind = (result as? RepositoryResult.Failure)?.kind
                store.change { copy(reverting = reverting - messageId).failedAction(kind) }
            }
        }
    }

    /** A reply of this thread was taken back outside the chat, over the page that showed its changes. */
    fun reverted(notice: SempRevertNotice) {
        val threadId = store.data.threadId ?: return
        // Every chat hears of every revert; only the one that holds the reply takes it.
        val others = store.data.messages.none { it.id == notice.messageId }
        if (others || notice.messageId in store.data.reverting || notice.messageId in store.data.reverted) return
        store.change { took(notice) }
        store.scope.launch { loader.reload(threadId) }
    }

    fun deliver(local: SempLocalMessage) {
        store.change {
            copy(locals = locals.map { if (it.id == local.id) it.copy(delivery = SempDelivery.SENDING) else it })
        }
        jobs[local.id]?.cancel()
        jobs[local.id] = store.scope.launch {
            // A chat that sent no request yet would send the staged references for whoever is signed in.
            val signIn = session.signIn
            if (signIn != null && local.attachments.isNotEmpty()) {
                currentCoroutineContext()[WrittenForKey]?.admits(signIn)
            }
            val threadId = store.data.threadId
            val request = SempSendRequest(
                threadId = threadId,
                subjectInboxItemId = inboxItemId.takeIf { threadId == null },
                text = local.text,
                context = local.refs,
            )
            val result = guarded { cases.send(request) }
            currentCoroutineContext().ensureActive()
            when (result) {
                is RepositoryResult.Content -> delivered(local, result.value.threadId)
                is RepositoryResult.Failure -> failed(local, result.kind)
                null -> failed(local, null)
            }
        }
    }

    private suspend fun delivered(local: SempLocalMessage, threadId: String) {
        session.unstage(local.attachments.map { it.key }.toSet())
        loader.reload(threadId)
        store.change { copy(locals = locals.filterNot { it.id == local.id }) }
        loader.ensurePolling()
    }

    private fun failed(local: SempLocalMessage, kind: FailureKind?) = store.change {
        copy(
            locals = locals.map {
                if (it.id == local.id) it.copy(delivery = SempDelivery.FAILED, failure = kind) else it
            },
        )
    }

    fun resolveUnsent(id: String, retry: Boolean) {
        val local = store.data.locals.firstOrNull { it.id == id } ?: return
        if (retry) deliver(local) else store.change { copy(locals = locals.filterNot { it.id == id }) }
    }

    /** Retries the failed reply [messageId], or writes the answer again. */
    fun reply(messageId: String, regenerate: Boolean) {
        val threadId = store.data.threadId ?: return
        store.scope.launch {
            val result = guarded {
                if (regenerate) cases.regenerate(threadId, messageId) else cases.retry(threadId, messageId)
            }
            currentCoroutineContext().ensureActive()
            when (result) {
                is RepositoryResult.Content -> loader.reload(threadId)
                is RepositoryResult.Failure -> store.change { failedAction(result.kind) }
                null -> store.change { failedAction(null) }
            }
        }
    }

    /** Runs the automatic task of a tick thread now, and watches for its run. */
    fun runAgain() {
        val tick = store.data.thread?.tick ?: return
        if (!tick.canTrigger || store.data.tickRunning) return
        store.change { copy(triggerFailed = false, tickRunning = true) }
        store.scope.launch {
            val result = guarded { cases.tasks.runTask(tick.heartbeatId) }
            currentCoroutineContext().ensureActive()
            if ((result as? RepositoryResult.Content)?.value == SempTaskTrigger.STARTED) {
                loader.ensurePolling()
            } else {
                store.change { copy(tickRunning = false, triggerFailed = true) }
            }
        }
    }
}

private fun localMessage(id: String, text: String, refs: List<SempRefInput>) = SempLocalMessage(
    id = id,
    text = text.trim(),
    attachments = emptyList(),
    refs = refs,
    delivery = SempDelivery.SENDING,
    failure = null,
)

/** The writes a chat makes. */
internal class SempSendCases(
    val send: SendSempMessage,
    val retry: RetrySempReply,
    val regenerate: RegenerateSempReply,
    val revert: RevertSempChanges,
    val tasks: SempProjectTaskRepository,
    val reverts: SempReverts,
)

/** A revert that wrote nothing is a failed action, and the reply can still be taken back. */
private fun SempThreadData.took(notice: SempRevertNotice): SempThreadData =
    if (notice.wroteNothing) {
        failedAction(null)
    } else {
        copy(reverted = reverted + (notice.messageId to notice))
    }
