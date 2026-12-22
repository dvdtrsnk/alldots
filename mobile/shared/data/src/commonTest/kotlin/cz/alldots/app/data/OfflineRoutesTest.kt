package cz.alldots.app.data

import io.ktor.http.HttpMethod
import kotlin.test.Test
import kotlin.test.assertEquals

class OfflineRoutesTest {
    @Test
    fun `the reads of transcripts habits mail filters trash and approvals are kept the others still are not`() {
        val reads = listOf(
            "/api/account/summary" to true,
            "/api/transcripts" to true,
            "/api/transcripts/t1" to true,
            "/api/trash/items?databaseId=d1" to true,
            "/api/trash/databases" to true,
            "/api/events/e1/tasks" to true,
            "/api/events/e1/transcript-action-items" to true,
            "/api/approval-requests?status=pending" to true,
            "/api/approval-requests/count?status=pending" to true,
            "/api/approval-requests/a1" to true,
            "/api/semp-status/summary" to true,
            "/api/ai-usage/summary" to true,
            "/api/mail/mailboxes" to true,
            "/api/mail/threads/facets?includeSubprojects=true" to true,
            "/api/habits?days=365" to true,
            "/api/mail/threads" to false,
            "/api/mail/threads/t1" to false,
            "/api/mail/mailboxes/m1/history-index" to false,
            "/api/search?q=bank" to false,
            "/api/agent-runs/r1" to false,
            "/api/auth/sessions" to false,
            "/api/ai-usage" to false,
            "/api/transcripts/t1/speaker-candidates" to false,
        )

        assertEquals(reads, reads.map { (path, _) -> path to OfflineRoutes.keeps(HttpMethod.Get, path) })
    }
}
