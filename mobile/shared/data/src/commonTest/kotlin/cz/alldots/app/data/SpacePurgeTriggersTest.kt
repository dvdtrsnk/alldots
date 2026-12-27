package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import io.ktor.http.HttpMethod
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertNotNull
import kotlin.test.assertNull

private const val RECORD = "00000000-0000-0000-0000-000000000001"
private val MAIL = ApiRequest(HttpMethod.Get, "/api/mail/threads/t1", space = SPACE_A)
private val ITEM = ApiRequest(HttpMethod.Get, "/api/items/$RECORD", space = SPACE_A)

@OptIn(ExperimentalCoroutinesApi::class)
class SpacePurgeTriggersTest : QueueReplayFixture() {
    private suspend fun kept(layer: OfflineLayer) {
        layer.read(QUEUE_SESSION, MAIL) { success("""{"threadId":"t1","messages":[{"emailId":"e1"}]}""") }
        layer.read(QUEUE_SESSION, ITEM) { success("""{"id":"$RECORD","sharedRecord":{}}""") }
        layer.store.pages.keep(account, KeptPage(RECORD, "secret", "e1", null, SPACE_A))
    }

    @Test fun `space frames purge the named mail and record independently`() = runTest {
        val layer = layer()
        kept(layer)
        val mail = SyncFrame.MailThreadChanged("t1").mailGone()
        layer.dropMail(account, SPACE_A, requireNotNull(mail))
        assertNull(layer.store.answers.answer(account, MAIL.key()))
        assertNotNull(layer.store.answers.answer(account, ITEM.key()))
        val record = SyncFrame.DatabaseChanged("health", RECORD, deleted = true).mailGone()
        layer.dropMail(account, SPACE_A, requireNotNull(record))
        assertNull(layer.store.answers.answer(account, ITEM.key()))
        assertNull(layer.store.pages.page(account, RECORD, SPACE_A))
    }

    @Test fun `catch up changes and reset purge the named content`() = runTest {
        val changes = listOf(
            SyncChangeDto("mailThread", threadId = "t1"),
            SyncChangeDto("item", databaseId = "health", itemId = RECORD),
        )
        for (gone in listOf(mailGoneOf(changes), MailGone.All)) {
            val layer = layer()
            kept(layer)
            layer.dropMail(account, SPACE_A, gone)
            assertNull(layer.store.answers.answer(account, MAIL.key()))
            assertNull(layer.store.answers.answer(account, ITEM.key()))
            assertNull(layer.store.pages.page(account, RECORD, SPACE_A))
        }
    }

    @Test fun `not found reads purge the corresponding space data`() = runTest {
        val layer = layer()
        kept(layer)
        val missing = ApiResponse.Failure(FailureKind.NOT_FOUND, 404)
        val content = ApiRequest(HttpMethod.Get, "/api/mail/messages/e1/content", space = SPACE_A)
        layer.read(QUEUE_SESSION, content) { missing }
        assertNull(layer.store.answers.answer(account, MAIL.key()))
        assertNotNull(layer.store.answers.answer(account, ITEM.key()))
        val page = ApiRequest(HttpMethod.Get, "/api/items/$RECORD/page", space = SPACE_A)
        layer.read(QUEUE_SESSION, page) { missing }
        assertNull(layer.store.answers.answer(account, ITEM.key()))
        assertNull(layer.store.pages.page(account, RECORD, SPACE_A))
    }
}
