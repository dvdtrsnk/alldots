package cz.alldots.app.presentation

import cz.alldots.app.core.BlockingEvent
import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.ItemMoveAudience
import cz.alldots.app.core.ItemMoveRefusal
import cz.alldots.app.core.ProjectRef
import cz.alldots.app.domain.ItemMoveOutcome
import cz.alldots.app.domain.ItemMovePreview
import cz.alldots.app.domain.ItemMoveRepository
import cz.alldots.app.domain.ItemMoveResult
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.Tenant
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals

private typealias PreviewAnswer = RepositoryResult<ItemMoveOutcome<ItemMovePreview>>
private typealias MoveAnswer = RepositoryResult<ItemMoveOutcome<ItemMoveResult>>

private val SHARED_A = ProjectRef("a", "A", spaceId = "space-a")

private fun preview(changesAudience: Boolean): PreviewAnswer =
    RepositoryResult.Content(ItemMoveOutcome.Done(ItemMovePreview(changesAudience, null)))

private val MOVED: MoveAnswer = RepositoryResult.Content(ItemMoveOutcome.Done(ItemMoveResult.Moved))
private val PREPARING: MoveAnswer =
    RepositoryResult.Content(ItemMoveOutcome.Done(ItemMoveResult.Preparing("t")))

@OptIn(ExperimentalCoroutinesApi::class)
class ItemMoveFlowTest {
    private val calls = mutableListOf<String>()
    private val views = mutableListOf<ItemMoveView>()
    private val moved = mutableListOf<Pair<String, Tenant>>()
    private var previewAnswer = CompletableDeferred(preview(changesAudience = true))
    private var moveAnswer = CompletableDeferred(MOVED)

    private val moves = object : ItemMoveRepository {
        override suspend fun preview(itemId: String, from: Tenant, projectId: String?): PreviewAnswer {
            heldBack()?.let { return it }
            calls += "preview $itemId $projectId"
            return previewAnswer.await()
        }

        override suspend fun move(itemId: String, from: Tenant, projectId: String?, to: Tenant): MoveAnswer {
            heldBack()?.let { return it }
            calls += "move $itemId $projectId $to"
            return moveAnswer.await()
        }
    }

    private fun TestScope.flow() = ItemMoveFlow(
        TestScope(UnconfinedTestDispatcher(testScheduler)),
        moves,
        { views += it },
        { id, to -> moved += id to to },
    )

    private val shown get() = views.last()

    @Test fun `a move inside one audience asks nothing`() = runTest {
        previewAnswer = CompletableDeferred(preview(changesAudience = false))

        flow().request("i", "Item", Tenant.Space("space-a"), SHARED_A)

        assertEquals(listOf("preview i a", "move i a Space(id=space-a)"), calls)
        assertEquals(ItemMoveView(), shown)
        assertEquals(listOf("i" to (Tenant.Space("space-a") as Tenant)), moved)
    }

    @Test fun `a move that changes the audience is offered and nothing is written before the confirmation`() = runTest {
        val cases = listOf(
            Triple(Tenant.Personal, SHARED_A, ItemMoveAudience.OTHERS_SEE),
            Triple(Tenant.Space("space-a"), null, ItemMoveAudience.OTHERS_LOSE),
            Triple(Tenant.Space("space-b"), SHARED_A, ItemMoveAudience.OTHERS_CHANGE),
        )
        cases.forEach { (from, project, audience) ->
            calls.clear()
            val flow = flow()

            flow.request("i", "Item", from, project)

            val offer = ItemMoveOffer("i", "Item", project?.id, project?.title, audience, null)
            assertEquals(ItemMoveView(offer = offer), shown)
            assertEquals(listOf("preview i ${project?.id}"), calls)

            flow.confirm()

            assertEquals(2, calls.size)
            assertEquals(ItemMoveView(), shown)
        }
        assertEquals(3, moved.size)
    }

    @Test fun `a dismissed offer writes nothing and a preview that is dismissed is dropped`() = runTest {
        val flow = flow()
        flow.request("i", "Item", Tenant.Personal, SHARED_A)
        flow.dismiss()
        flow.confirm()

        previewAnswer = CompletableDeferred()
        flow.request("j", "Item", Tenant.Personal, SHARED_A)
        flow.dismiss()
        previewAnswer.complete(preview(changesAudience = false))

        assertEquals(ItemMoveView(), shown)
        assertEquals(listOf("preview i a", "preview j a"), calls)
    }

    @Test fun `a transfer is shown as preparing until it is dismissed or another move is asked`() = runTest {
        moveAnswer = CompletableDeferred(PREPARING)
        val flow = flow()
        flow.request("i", "Item", Tenant.Personal, SHARED_A)
        flow.confirm()

        assertEquals(ItemMoveView(preparing = true), shown)
        assertEquals(emptyList(), moved)

        flow.dismiss()
        assertEquals(ItemMoveView(), shown)
    }

    @Test fun `a refusal and a failure take the offer down and are shown`() = runTest {
        val cases = listOf(
            RepositoryResult.Content(ItemMoveOutcome.Refused(ItemMoveRefusal.READ_ONLY)) to
                ItemMoveView(refusal = ItemMoveRefusal.READ_ONLY),
            RepositoryResult.Failure(FailureKind.UNAVAILABLE) to ItemMoveView(failure = FailureKind.UNAVAILABLE),
        )
        cases.forEach { (answer, view) ->
            previewAnswer = CompletableDeferred(preview(changesAudience = true))
            moveAnswer = CompletableDeferred(answer as MoveAnswer)
            val flow = flow()
            flow.request("i", "Item", Tenant.Personal, SHARED_A)
            flow.confirm()
            assertEquals(view, shown)

            previewAnswer = CompletableDeferred(answer as PreviewAnswer)
            flow.request("i", "Item", Tenant.Personal, SHARED_A)
            assertEquals(view, shown)
        }
    }

    @Test fun `one request runs at a time`() = runTest {
        previewAnswer = CompletableDeferred()
        val flow = flow()
        flow.request("i", "Item", Tenant.Personal, SHARED_A)
        flow.request("j", "Item", Tenant.Personal, SHARED_A)
        flow.confirm()

        assertEquals(listOf("preview i a"), calls)

        moveAnswer = CompletableDeferred()
        previewAnswer.complete(preview(changesAudience = true))
        flow.confirm()
        flow.confirm()
        flow.request("j", "Item", Tenant.Personal, SHARED_A)

        assertEquals(listOf("preview i a", "move i a Space(id=space-a)"), calls)
    }

    @Test fun `the answer of a confirmed move is shown after a dismissal and a screen's refusal leaves it`() = runTest {
        moveAnswer = CompletableDeferred()
        val flow = flow()
        flow.request("i", "Item", Tenant.Personal, SHARED_A)
        flow.confirm()
        flow.refuse(ItemMoveRefusal.PROJECT_SHARED)
        flow.dismiss()

        assertEquals(ItemMoveView(working = true), shown)

        moveAnswer.complete(MOVED)

        assertEquals(ItemMoveView(), shown)
        assertEquals(1, moved.size)
    }

    @Test fun `a screen's refusal drops the preview that is out`() = runTest {
        previewAnswer = CompletableDeferred()
        val flow = flow()
        flow.request("i", "Item", Tenant.Personal, SHARED_A)
        flow.refuse(ItemMoveRefusal.OWNER_REQUIRED)
        previewAnswer.complete(preview(changesAudience = false))

        assertEquals(ItemMoveView(refusal = ItemMoveRefusal.OWNER_REQUIRED), shown)
        assertEquals(listOf("preview i a"), calls)
    }

    @Test fun `a refusal for events shows them, from the dry run and from the move`() = runTest {
        val events = listOf(BlockingEvent("e1", "Kotel", "2027-03-14", null))
        listOf(ItemMoveRefusal.EVENTS_NOT_SAVED, ItemMoveRefusal.CALENDAR_SIGN_IN).forEach { refusal ->
            previewAnswer = CompletableDeferred(RepositoryResult.Content(ItemMoveOutcome.Refused(refusal, events)))
            flow().request("i", "Item", Tenant.Personal, SHARED_A)
            assertEquals(ItemMoveView(refusal = refusal, events = events), shown, refusal.name)

            previewAnswer = CompletableDeferred(preview(changesAudience = false))
            moveAnswer = CompletableDeferred(RepositoryResult.Content(ItemMoveOutcome.Refused(refusal, events)))
            flow().request("i", "Item", Tenant.Personal, SHARED_A)
            assertEquals(ItemMoveView(refusal = refusal, events = events), shown, refusal.name)
        }
    }
}
