package cz.alldots.app.data

import io.ktor.http.HttpMethod
import kotlin.test.Test
import kotlin.test.assertEquals

class OfflineRoutesTest {
    @Test
    fun `the reads of mail filters spaces trash approvals and account summaries are kept the others are not`() {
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
            "/api/spaces" to true,
            "/api/spaces/s1/members" to true,
            "/api/space-invitations" to true,
            "/api/events/e1/bindings" to true,
            "/api/spaces/s1/invitations" to false,
            "/api/spaces/s1" to false,
            "/api/mail/mailboxes" to true,
            "/api/mail/threads/facets?includeSubprojects=true" to true,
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
