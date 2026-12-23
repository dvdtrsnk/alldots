package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.InboxSpaceRefusal
import cz.alldots.app.domain.InboxOutcome
import cz.alldots.app.domain.InboxSpaceConfirmation
import cz.alldots.app.domain.InboxType
import cz.alldots.app.domain.RepositoryResult
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

private const val AT_SPACE = "confirm a v0 s1/p1"
private const val AT_SERVER = "confirm a v0 null"
private const val DISCARD_AT_SERVER = "reject a v0"
private const val PERSONAL = "confirm a null"
private const val DISCARD = "reject a"

/** What the person decides about the card on top. */
private enum class Decision { INTO_SPACE, PERSONAL, DISCARD }

/** How the server ends a decision it is asked for its own answer about. */
private enum class Said { ACCEPTED, REFUSED, REJECTED, UNANSWERED }

/** What the person sees after a decision. */
private enum class Shown { LEFT_APPROVED, LEFT_DISCARDED, REFUSAL, PROBLEM }

/**
 * One state of the decision on the top card. With [lost] an earlier confirmation into the space got no answer. [server]
 * answers a decision that needs the server's own answer, and [personal] tells whether the personal path takes one.
 * [sent] are the requests of the decision in their order. [asksNext] tells whether the server is asked first when the
 * person then approves the card that stayed into the personal tenant.
 */
private data class DecisionCase(
    val lost: Boolean,
    val decision: Decision,
    val server: Said?,
    val personal: Boolean?,
    val sent: List<String>,
    val shown: Shown,
    val asksNext: Boolean = false,
)

/** Every way a decision on the top card can end, with and without an earlier confirmation that got no answer. */
@OptIn(ExperimentalCoroutinesApi::class)
class InboxDecisionStatesTest : InboxSpaceFixture() {
    private val rejected = RepositoryResult.Failure(FailureKind.REJECTED)

    private val cases = listOf(
        DecisionCase(false, Decision.PERSONAL, null, true, listOf(PERSONAL), Shown.LEFT_APPROVED),
        DecisionCase(false, Decision.PERSONAL, null, false, listOf(PERSONAL), Shown.PROBLEM),
        DecisionCase(false, Decision.INTO_SPACE, Said.ACCEPTED, null, listOf(AT_SPACE), Shown.LEFT_APPROVED),
        DecisionCase(false, Decision.INTO_SPACE, Said.REFUSED, null, listOf(AT_SPACE), Shown.REFUSAL),
        DecisionCase(false, Decision.INTO_SPACE, Said.REJECTED, null, listOf(AT_SPACE), Shown.PROBLEM),
        DecisionCase(false, Decision.INTO_SPACE, Said.UNANSWERED, null, listOf(AT_SPACE), Shown.PROBLEM, true),
        DecisionCase(false, Decision.DISCARD, null, true, listOf(DISCARD), Shown.LEFT_DISCARDED),
        DecisionCase(false, Decision.DISCARD, null, false, listOf(DISCARD), Shown.PROBLEM),
        DecisionCase(true, Decision.INTO_SPACE, Said.ACCEPTED, null, listOf(AT_SPACE), Shown.LEFT_APPROVED),
        DecisionCase(true, Decision.INTO_SPACE, Said.REFUSED, null, listOf(AT_SPACE), Shown.REFUSAL),
        DecisionCase(true, Decision.INTO_SPACE, Said.REJECTED, null, listOf(AT_SPACE), Shown.PROBLEM, true),
        DecisionCase(true, Decision.INTO_SPACE, Said.UNANSWERED, null, listOf(AT_SPACE), Shown.PROBLEM, true),
        DecisionCase(true, Decision.PERSONAL, Said.ACCEPTED, null, listOf(AT_SERVER), Shown.LEFT_APPROVED),
        DecisionCase(true, Decision.PERSONAL, Said.REFUSED, null, listOf(AT_SERVER), Shown.REFUSAL),
        DecisionCase(true, Decision.PERSONAL, Said.REJECTED, null, listOf(AT_SERVER), Shown.PROBLEM, true),
        DecisionCase(true, Decision.PERSONAL, Said.UNANSWERED, true, listOf(AT_SERVER, PERSONAL), Shown.LEFT_APPROVED),
        DecisionCase(true, Decision.PERSONAL, Said.UNANSWERED, false, listOf(AT_SERVER, PERSONAL), Shown.PROBLEM, true),
        DecisionCase(true, Decision.DISCARD, Said.ACCEPTED, null, listOf(DISCARD_AT_SERVER), Shown.LEFT_DISCARDED),
        DecisionCase(true, Decision.DISCARD, Said.REJECTED, null, listOf(DISCARD_AT_SERVER), Shown.PROBLEM, true),
        DecisionCase(true, Decision.DISCARD, Said.UNANSWERED, null, listOf(DISCARD_AT_SERVER), Shown.PROBLEM, true),
    )

    @Test fun `each decision ends as its answer says and is counted once`() = runTest(dispatcher) {
        for (case in cases) {
            val listed = mutableListOf(card(), card("b"))
            val inbox = ScriptedInbox({ RepositoryResult.Content(inboxStack(*listed.toTypedArray())) })
            val vm = headedForGarden(inbox)
            if (case.lost) loseAnswer(vm)
            decisions.calls.clear()
            inbox.calls.clear()
            script(inbox, case.server, case.personal != false)

            decide(vm, case.decision)

            assertEquals(case.sent, sent(inbox), "$case")
            assertFalse(vm.state.value.busy, "$case")
            assertEquals(case.shown, shown(vm), "$case")
            val left = case.shown == Shown.LEFT_APPROVED || case.shown == Shown.LEFT_DISCARDED
            assertEquals(if (left) 1 else 0, vm.state.value.handled + vm.state.value.dropped, "$case")
            assertEquals(left, vm.state.value.canUndo, "$case")

            if (!left) {
                decisions.calls.clear()
                inbox.calls.clear()
                script(inbox, Said.ACCEPTED, personal = true)
                decide(vm, Decision.PERSONAL)
                assertEquals(listOf(if (case.asksNext) AT_SERVER else PERSONAL), sent(inbox), "$case, then approved")
                assertEquals(1, vm.state.value.handled, "$case, then approved")
            }

            listed.removeAll { it.id == "a" }
            decisions.calls.clear()
            vm.onAction(InboxAction.Refresh)
            runCurrent()
            assertTrue(decisions.calls.isEmpty(), "$case, a card that was decided is not asked about again")
            vm.close()
        }
    }

    @Test fun `a discard refused over a confirmation whose answer was lost tells where the card went`() =
        runTest(dispatcher) {
            val confirm = decisions.onConfirm
            val both = stackOf(card(), card("b"))
            val vm = headedForGarden(ScriptedInbox(both, both, stackOf(card("b"))))
            loseAnswer(vm)
            decisions.calls.clear()
            decisions.onConfirm = confirm
            val gate = CompletableDeferred<Unit>()
            decisions.onReject = answersLate(gate, rejected)

            vm.onAction(InboxAction.Reject)
            changes.emit(Unit)
            runCurrent()
            assertEquals(listOf("a", "b"), vm.ids(), "The server lists the card no more, but it has not answered yet")
            assertTrue(vm.state.value.busy)
            assertTrue(vm.top().confirming, "A card that waits for the server cannot be changed")
            gate.complete(Unit)
            runCurrent()

            assertEquals(listOf(DISCARD_AT_SERVER, AT_SPACE), decisions.calls)
            assertEquals(listOf("b"), vm.ids())
            assertEquals("Rodina", vm.state.value.result?.spaceName)
            assertEquals(1, vm.state.value.handled)
            assertEquals(0, vm.state.value.dropped)
            assertNull(vm.state.value.problem)
            vm.close()
        }

    @Test fun `a card that became one of another kind after a lost answer is decided as its kind asks`() =
        runTest(dispatcher) {
            val both = stackOf(card(), card("b"))
            val inbox = ScriptedInbox(both, both, stackOf(inboxClarifyCard("a"), card("b")))
            inbox.types = RepositoryResult.Content(listOf(InboxType("t1", "Task", "T", null)))
            val vm = headedForGarden(inbox)
            loseAnswer(vm)
            vm.onAction(InboxAction.Refresh)
            runCurrent()
            decisions.calls.clear()
            vm.onAction(InboxAction.Pick("a", "type", "t1"))

            approve(vm)

            assertTrue(decisions.calls.isEmpty())
            assertEquals(listOf("type a t1"), inbox.calls.filter { it.startsWith("type ") })
            vm.close()
        }

    @Test fun `a question about a lost answer that a refused change stopped is asked once more`() =
        runTest(dispatcher) {
            val vm = headedForGarden(ScriptedInbox(stackOf(card(), card("b")), stackOf(card("b"))))
            val confirm = decisions.onConfirm
            val answers = ArrayDeque(listOf(OFFLINE, rejected, OFFLINE, rejected))
            decisions.onConfirm = { answers.removeFirstOrNull() ?: confirm() }

            approve(vm)
            assertEquals(3, decisions.calls.size)
            assertNull(vm.state.value.result, "The connection was lost again, so the question stays open")
            vm.onAction(InboxAction.Refresh)
            runCurrent()

            assertEquals(List(5) { AT_SPACE }, decisions.calls)
            assertEquals("Rodina", vm.state.value.result?.spaceName)
            assertEquals(1, vm.state.value.handled)
            vm.close()
        }

    @Test fun `a closed Inbox asks nothing more about a lost answer`() = runTest(dispatcher) {
        val vm = headedForGarden(ScriptedInbox(stackOf(card(), card("b")), stackOf(card("b"))))
        val gate = CompletableDeferred<Unit>()
        val answers = ArrayDeque(listOf({ OFFLINE }, answersLate(gate, rejected)))
        decisions.onConfirm = { answers.removeFirst()() }
        approve(vm)
        assertEquals(2, decisions.calls.size)

        vm.close()
        gate.complete(Unit)
        runCurrent()

        assertEquals(2, decisions.calls.size)
    }

    /** Approves the top card into the space without getting an answer. */
    private fun TestScope.loseAnswer(vm: InboxViewModel) {
        decisions.onConfirm = { OFFLINE }
        approve(vm)
        assertEquals(InboxProblem.DECISION, vm.state.value.problem)
    }

    private fun script(inbox: ScriptedInbox, server: Said?, personal: Boolean) {
        decisions.onConfirm = {
            when (server) {
                Said.REFUSED -> refused(InboxSpaceRefusal.CARD_CHANGED)
                Said.REJECTED -> rejected
                Said.UNANSWERED -> OFFLINE
                Said.ACCEPTED, null ->
                    RepositoryResult.Content(
                        InboxSpaceConfirmation.Confirmed(InboxOutcome("Task", "tasks", "item-9", "s1")),
                    )
            }
        }
        decisions.onReject = {
            when (server) {
                Said.UNANSWERED -> OFFLINE
                Said.REFUSED, Said.REJECTED -> rejected
                Said.ACCEPTED, null -> RepositoryResult.Content(Unit)
            }
        }
        inbox.onConfirm =
            { _, _ -> if (personal) RepositoryResult.Content(InboxOutcome("Task", "tasks", "item-1")) else OFFLINE }
        inbox.onUnit = { if (personal) RepositoryResult.Content(Unit) else OFFLINE }
    }

    private fun TestScope.decide(vm: InboxViewModel, decision: Decision) {
        if (decision == Decision.PERSONAL) {
            vm.onAction(InboxAction.OpenDestinations("a"))
            vm.onAction(InboxAction.PickSpace(null))
        }
        vm.onAction(if (decision == Decision.DISCARD) InboxAction.Reject else InboxAction.Approve)
        runCurrent()
    }

    private fun sent(inbox: ScriptedInbox) =
        decisions.calls + inbox.calls.filter { it.startsWith("confirm") || it.startsWith("reject") }

    private fun shown(vm: InboxViewModel): Shown {
        val state = vm.state.value
        return when {
            "a" !in vm.ids() -> if (state.handled > 0) Shown.LEFT_APPROVED else Shown.LEFT_DISCARDED
            vm.top().refusal != null -> Shown.REFUSAL
            else -> Shown.PROBLEM.also { assertEquals(InboxProblem.DECISION, state.problem) }
        }
    }
}
