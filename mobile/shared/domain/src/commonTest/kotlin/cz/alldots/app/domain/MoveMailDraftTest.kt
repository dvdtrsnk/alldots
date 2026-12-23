package cz.alldots.app.domain

import cz.alldots.app.core.FailureKind
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs

@OptIn(ExperimentalCoroutinesApi::class)
class MoveMailDraftTest {
    private val drafts = MailboxesWithDrafts()
    private val move = MoveMailDraft(drafts)

    @Test
    fun `a new message is made in the other mailbox with its files and the old draft goes`() = runTest {
        val old = draft("old", MailDraftMode.NEW, files = listOf(file("f1", "a.pdf")))

        val moved = assertIs<MailWrite.Done<MailMovedDraft>>(move(old, FIELDS)).value

        assertEquals("new", moved.draft.id)
        assertEquals(mapOf("f1" to "copy-f1"), moved.files)
        assertEquals(listOf("create", "attach f1", "discard old"), drafts.calls)
    }

    @Test
    fun `a forward keeps the files the server put there and loses those the person took off`() = runTest {
        drafts.prefilled = listOf(file("s1", "a.pdf"), file("s2", "taken-off.pdf"))
        val old = draft("old", MailDraftMode.FORWARD, files = listOf(file("f1", "a.pdf"), file("f2", "b.pdf")))

        val moved = assertIs<MailWrite.Done<MailMovedDraft>>(move(old, FIELDS)).value

        assertEquals(mapOf("f1" to "s1", "f2" to "copy-f2"), moved.files)
        assertEquals(listOf("prefill", "update", "attach f2", "detach s2", "discard old"), drafts.calls)
    }

    @Test
    fun `a draft that cannot be finished goes and the old one stays`() = runTest {
        for (failing in listOf("update", "attach f1", "detach s1")) {
            drafts.calls.clear()
            drafts.failing = failing
            drafts.prefilled = listOf(file("s1", "other.pdf"))
            val old = draft("old", MailDraftMode.REPLY, files = listOf(file("f1", "a.pdf")))

            assertEquals(MailWrite.Failed(FailureKind.UNAVAILABLE), move(old, FIELDS), failing)
            assertEquals(listOf(failing, "discard new"), drafts.calls.takeLast(2))
        }
    }

    @Test
    fun `a draft that was not finished goes also when the caller is gone`() = runTest {
        drafts.waiting = "update"

        val moving = launch { move(draft("old", MailDraftMode.REPLY), FIELDS) }
        runCurrent()
        moving.cancelAndJoin()

        assertEquals(listOf("prefill", "update", "discard new"), drafts.calls)
    }

    @Test
    fun `nothing is discarded when the other draft could not be made`() = runTest {
        drafts.failing = "create"

        assertEquals(MailWrite.Failed(FailureKind.UNAVAILABLE), move(draft("old", MailDraftMode.NEW), FIELDS))
        assertEquals(listOf("create"), drafts.calls)
    }

    @Test
    fun `an old draft the server would not delete does not undo the move`() = runTest {
        drafts.failing = "discard old"

        assertIs<MailWrite.Done<MailMovedDraft>>(move(draft("old", MailDraftMode.NEW), FIELDS))
        assertEquals(listOf("create", "discard old"), drafts.calls)
    }
}

private val FIELDS = MailDraftFields("work", "me@work.cz", emptyList(), emptyList(), emptyList(), "Hi", "Text")

private fun file(id: String, name: String) = MailDraftAttachment(id, name, byteSize = 1)

private fun draft(id: String, mode: MailDraftMode, files: List<MailDraftAttachment> = emptyList()) = MailDraft(
    id = id,
    mailboxId = "home",
    from = "me@home.cz",
    to = emptyList(),
    cc = emptyList(),
    bcc = emptyList(),
    subject = "Hi",
    body = "Text",
    threadId = null,
    mode = mode,
    sourceEmailId = if (mode == MailDraftMode.NEW) null else "source",
    createdByAgent = false,
    version = "1",
    attachments = files,
)

/** Makes the draft `new`, which begins with the files in [prefilled] when the server fills it from a message. */
private class MailboxesWithDrafts : MailDraftRepository {
    var prefilled = emptyList<MailDraftAttachment>()
    var failing: String? = null

    /** The call that never answers. */
    var waiting: String? = null
    val calls = mutableListOf<String>()
    private var made = draft("new", MailDraftMode.NEW)

    private fun <T> call(name: String, answer: () -> T): RepositoryResult<T> {
        calls += name
        if (name == failing) return RepositoryResult.Failure(FailureKind.UNAVAILABLE)
        return RepositoryResult.Content(answer())
    }

    private fun write(name: String, files: (List<MailDraftAttachment>) -> List<MailDraftAttachment>) = call(name) {
        made = made.copy(attachments = files(made.attachments))
        MailOutcome.Done(made)
    }

    override suspend fun create(fields: MailDraftFields, threadId: String?) = write("create") { emptyList() }

    override suspend fun createPrefilled(prefill: MailPrefill) = write("prefill") { prefilled }

    override suspend fun update(
        draftId: String,
        version: String,
        fields: MailDraftFields,
    ): RepositoryResult<MailOutcome<MailDraft>> {
        val updated = write("update") { it }
        if (waiting == "update") awaitCancellation()
        return updated
    }

    override suspend fun attachStored(draftId: String, fileItemId: String) =
        write("attach $fileItemId") { it + file("copy-$fileItemId", "copy.pdf") }

    override suspend fun detach(draftId: String, fileItemId: String) =
        write("detach $fileItemId") { files -> files.filter { it.fileItemId != fileItemId } }

    override suspend fun discard(draftId: String) = call("discard $draftId") { }

    override suspend fun attach(draftId: String, file: MailDraftFile) = error("Not part of a move")

    override suspend fun read(draftId: String) = error("Not part of a move")

    override suspend fun unsent() = error("Not part of a move")

    override suspend fun send(draftId: String) = error("Not part of a move")

    override suspend fun contacts(query: String, exclude: List<String>) = error("Not part of a move")
}
