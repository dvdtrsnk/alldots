package cz.alldots.app.domain

import cz.alldots.app.core.FailureKind
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

private const val ID = "0b6f3f0e-6f0a-4a39-9d55-0c7d7d0f5a11"
private const val OTHER = "1c7e4a1f-7a1b-4b4a-8e66-1d8e8e1a6b22"

class SempMentionTextTest {

    private fun span(start: Int, title: String, id: String = ID) =
        SempMentionSpan(start, title.length + 1, id, "d", title)

    @Test fun `mentions are sent as links where they stand in the sentence`() {
        val text = "Move @Plan under @Diary please"
        val sent = SempMentionText.encode(text, listOf(span(17, "Diary", OTHER), span(5, "Plan")))
        assertEquals("Move [@Plan](alldots://items/$ID) under [@Diary](alldots://items/$OTHER) please", sent)
    }

    @Test fun `a sent message reads back as it was written with the places of its mentions`() {
        val text = "Move 😀 @Plan under @Diary"
        val mentions = listOf(span(8, "Plan"), span(20, "Diary", OTHER))
        val read = SempMentionText.read(SempMentionText.encode(text, mentions))
        assertEquals(text, read.text)
        assertEquals(listOf(SempTextMention(8, 5, ID), SempTextMention(20, 6, OTHER)), read.mentions)
    }

    @Test fun `brackets in a title cannot break the link and a span outside the text is left alone`() {
        val sent = SempMentionText.encode("@[a]b", listOf(SempMentionSpan(0, 5, ID, "d", "[a]\nb")))
        assertEquals("[@ab](alldots://items/$ID)", sent)
        assertEquals("ab", SempMentionText.encode("ab", listOf(SempMentionSpan(1, 5, ID, "d", "x"))))
    }

    @Test fun `an ordinary link is not a mention`() {
        val text = "see [the docs](https://example.com) and [@x](https://example.com)"
        assertEquals(SempReadText(text, emptyList()), SempMentionText.read(text))
    }

    @Test fun `the at sign being typed opens the list only where a mention can begin`() {
        val cases = listOf(
            Triple("@", 1, SempMentionTrigger(0, "")),
            Triple("open @Pla", 9, SempMentionTrigger(5, "Pla")),
            Triple("open @Plan of work", 18, SempMentionTrigger(5, "Plan of work")),
            Triple("(@a", 3, SempMentionTrigger(1, "a")),
            Triple("me@example.com", 14, null),
            Triple("@ then", 6, null),
            Triple("@a\nb", 4, null),
            Triple("@" + "a".repeat(SEMP_MENTION_QUERY_MAX + 1), SEMP_MENTION_QUERY_MAX + 2, null),
            Triple("no at", 5, null),
            Triple("@a", 0, null),
            Triple("@a", 9, null),
        )
        cases.forEach { (text, caret, expected) ->
            assertEquals(expected, SempMentionText.trigger(text, caret, emptyList()), text)
        }
    }

    @Test fun `a mention already made opens no list`() {
        assertNull(SempMentionText.trigger("@Plan x", 7, listOf(span(0, "Plan"))))
    }

    @Test fun `an upload keeps the suffix of a too long name and refuses a too large file`() = runTest {
        val repository = UploadOnly()
        val upload = UploadSempFile(repository)
        upload("ž".repeat(150) + ".pdf", "application/pdf", ByteArray(1))
        val name = repository.names.single()
        assertTrue(name.encodeToByteArray().size <= 200)
        assertTrue(name.endsWith(".pdf"))

        val refused = upload("big.bin", "application/octet-stream", ByteArray(SEMP_MAX_FILE_BYTES.toInt() + 1))
        assertEquals(RepositoryResult.Failure(FailureKind.REJECTED), refused)
        assertEquals(1, repository.names.size)
    }

    @Test fun `mentions give way to files and staged objects, which are never dropped`() {
        fun refs(prefix: String, count: Int) = List(count) { SempRefInput(SempRefKind.ITEM, "$prefix$it", "d") }

        val fitting = sempMessageRefs(refs("file", SEMP_MAX_CONTEXT - 1), refs("mention", 3))

        assertEquals(SEMP_MAX_CONTEXT, fitting?.size)
        assertEquals("mention0", fitting?.last()?.id)
        assertNull(sempMessageRefs(refs("file", SEMP_MAX_CONTEXT + 1), emptyList()))
    }
}

private class UploadOnly(private val refused: SempRepository = Refusing) : SempRepository by refused {
    val names = mutableListOf<String>()

    override suspend fun uploadFile(name: String, mimeType: String, bytes: ByteArray): RepositoryResult<SempUpload> {
        names += name
        return RepositoryResult.Content(SempUpload("i", "d"))
    }
}

private object Refusing : SempRepository {
    override suspend fun threads(query: SempThreadsQuery): RepositoryResult<SempThreadsPage> = error("unused")

    override suspend fun thread(threadId: String): RepositoryResult<SempThread> = error("unused")

    override suspend fun messages(threadId: String, before: String?): RepositoryResult<SempMessagesPage> =
        error("unused")

    override suspend fun send(request: SempSendRequest): RepositoryResult<SempSendReceipt> = error("unused")

    override suspend fun retry(threadId: String, messageId: String): RepositoryResult<Unit> = error("unused")

    override suspend fun regenerate(threadId: String, messageId: String): RepositoryResult<Unit> = error("unused")

    override suspend fun uploadFile(name: String, mimeType: String, bytes: ByteArray): RepositoryResult<SempUpload> =
        error("unused")

    override suspend fun mentions(query: String): RepositoryResult<List<SempMentionHit>> = error("unused")

    override suspend fun review(messageId: String, itemId: String): RepositoryResult<SempReview> = error("unused")

    override suspend fun revert(messageId: String): RepositoryResult<SempRevertResult> = error("unused")
}
