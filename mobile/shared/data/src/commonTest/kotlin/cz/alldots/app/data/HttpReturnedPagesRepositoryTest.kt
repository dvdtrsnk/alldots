package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.ReturnedPage
import cz.alldots.app.domain.RepositoryResult
import io.ktor.http.HttpMethod
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class HttpReturnedPagesRepositoryTest {
    private fun repository(recorder: Recorder) = HttpReturnedPagesRepository(recorder.api)

    @Test fun `the pages of an item are read from its route and kept for offline reading`() = runTest {
        val body = """{"pages":[{"id":"r1","title":"Chalupa","createdAt":"2026-12-20T09:00:00.000Z"}]}"""
        val recorder = Recorder { json(body) }

        val read = repository(recorder).returnedPages("p 1")

        val page = ReturnedPage("r1", "Chalupa", "2026-12-20T09:00:00.000Z")
        assertEquals(RepositoryResult.Content(listOf(page)), read)
        val path = recorder.requests.single().url.encodedPath
        assertEquals("/api/items/p%201/returned-pages", path)
        assertTrue(OfflineRoutes.keeps(HttpMethod.Get, path))
    }

    @Test fun `a page without its title is invalid data`() = runTest {
        val body = """{"pages":[{"id":"r1","createdAt":"2026-12-20T09:00:00.000Z"}]}"""

        val read = repository(Recorder { json(body) }).returnedPages("p1")

        assertEquals(RepositoryResult.Failure(FailureKind.INVALID_DATA), read)
    }
}
