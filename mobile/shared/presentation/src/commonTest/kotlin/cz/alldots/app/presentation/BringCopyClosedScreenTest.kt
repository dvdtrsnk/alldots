package cz.alldots.app.presentation

import cz.alldots.app.domain.RepositoryResult
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancel
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals

@OptIn(ExperimentalCoroutinesApi::class)
class BringCopyClosedScreenTest {

    private val dispatcher = StandardTestDispatcher()

    @Test fun `the own link is written also when the screen closes meanwhile`() = runTest(dispatcher) {
        val fixture = BringFixture()
        val scope = CoroutineScope(dispatcher + Job())
        val gate = CompletableDeferred<Unit>()
        var written = false
        val flow = BringCopyFlow(scope, fixture.choices(), fixture.copies, {}) {}
        flow.ask(
            BringRequest(
                itemId = "a",
                name = "a",
                kind = BringKind.PERSON,
                spaceId = "s1",
                projectId = "p-shared",
                link = { RepositoryResult.Content(Unit) },
                onlyForMe = {
                    gate.await()
                    written = true
                    RepositoryResult.Content(Unit)
                },
                finished = {},
            ),
        )
        runCurrent()

        flow.onlyForMe()
        runCurrent()
        scope.cancel()
        gate.complete(Unit)
        runCurrent()

        assertEquals(true, written)
    }
}
