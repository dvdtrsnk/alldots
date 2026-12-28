package cz.alldots.app.data

import io.ktor.http.HttpMethod
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.coroutines.CoroutineContext
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

@OptIn(ExperimentalCoroutinesApi::class)
class KeptRecordsCancellationTest {
    @Test fun `cancellation after removing answers also removes record pages`() = runTest {
        val delegate = StandardTestDispatcher(testScheduler)
        var armed = false
        var completed = 0
        lateinit var purge: Job
        val dispatcher = object : CoroutineDispatcher() {
            override fun dispatch(context: CoroutineContext, block: Runnable) {
                delegate.dispatch(context) {
                    block.run()
                    if (armed && ++completed == 3) purge.cancel()
                }
            }
        }
        val store = OfflineStore(newTestDirectory(), dispatcher)
        val account = accountKey(QUEUE_SESSION)
        val record = "00000000-0000-0000-0000-000000000001"
        val request = ApiRequest(HttpMethod.Get, "/api/items/$record", space = SPACE_A)
        store.answers.keep(account, request.key(), KeptAnswer(200, """{"id":"$record","sharedRecord":{}}""", null))
        store.pages.keep(account, KeptPage(record, "secret", "e1", null, SPACE_A))

        purge = launch(start = CoroutineStart.LAZY) { store.purgeRecords(account, SPACE_A, MailGone.All) }
        armed = true
        purge.start()
        runCurrent()

        assertTrue(purge.isCancelled)
        assertEquals(4, completed)
        assertNull(store.answers.answer(account, request.key()))
        assertNull(store.pages.page(account, record, SPACE_A))
    }
}
