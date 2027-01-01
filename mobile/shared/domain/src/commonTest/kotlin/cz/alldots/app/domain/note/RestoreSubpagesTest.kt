package cz.alldots.app.domain.note

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.PageDocument
import cz.alldots.app.domain.PageWrite
import cz.alldots.app.domain.RepositoryResult
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals

class RestoreSubpagesTest {
    private class Pages(val answer: RepositoryResult<Unit>) : NotePageRepository {
        val restored = mutableListOf<List<String>>()

        override suspend fun restoreSubpages(pageItemIds: List<String>): RepositoryResult<Unit> {
            restored += pageItemIds
            return answer
        }

        override suspend fun read(itemId: String): RepositoryResult<PageDocument> = error("unused")

        override fun author(): String? = "me"

        override suspend fun replace(
            itemId: String,
            markdown: String,
            etag: String,
            base: String,
            author: String?,
        ): RepositoryResult<PageWrite> = error("unused")

        override suspend fun info(itemId: String): RepositoryResult<NotePageInfo> = error("unused")

        override suspend fun subpageFromBlock(itemId: String, blockId: String): RepositoryResult<String?> =
            error("unused")

        override suspend fun duplicateSubpage(pageItemId: String): RepositoryResult<Unit> = error("unused")

        override suspend fun rename(pageItemId: String, title: String, over: String?): RepositoryResult<Unit> =
            error("unused")
    }

    private val now = PageDocument("[Here](alldots://page/a)", "v1", onServer = "[Waits](alldots://page/b)")

    @Test fun `only a page neither the device nor the server names comes out of the trash`() = runTest {
        val pages = Pages(RepositoryResult.Content(Unit))
        val restore = RestoreSubpages(pages)
        assertEquals(RepositoryResult.Content(false), restore(setOf("a", "b"), now))
        assertEquals(emptyList(), pages.restored)

        assertEquals(RepositoryResult.Content(true), restore(setOf("a", "b", "c"), now))
        assertEquals(listOf(listOf("c")), pages.restored)
    }

    @Test fun `a refusal is the answer`() = runTest {
        val refused = RepositoryResult.Failure(FailureKind.REJECTED)
        assertEquals(refused, RestoreSubpages(Pages(refused))(setOf("c"), now))
    }
}
