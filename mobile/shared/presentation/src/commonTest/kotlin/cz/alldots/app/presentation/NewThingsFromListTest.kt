package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.CollectionItem
import cz.alldots.app.domain.CollectionProperty
import cz.alldots.app.domain.CollectionSchema
import cz.alldots.app.domain.FieldValue
import cz.alldots.app.domain.FilterTree
import cz.alldots.app.domain.PropertyKind
import cz.alldots.app.domain.RepositoryResult
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull

private val INTERNAL_KEYS =
    listOf("seriesId", "icalUid", "timeZone", "recurrenceRule", "recurrenceId", "subscribedEventKey")

/** What the list of a related collection lets a person make, what a refusal of it shows, and which texts it shows. */
@OptIn(ExperimentalCoroutinesApi::class)
class NewThingsFromListTest : MainDispatcherTest() {
    private fun TestScope.effectsOf(vm: CollectionViewModel): List<CollectionEffect> {
        val effects = mutableListOf<CollectionEffect>()
        backgroundScope.launch { vm.effects.collect { effects += it } }
        runCurrent()
        return effects
    }

    private fun TestScope.create(vm: CollectionViewModel) {
        vm.onAction(CollectionAction.Write.Create("Garden"))
        runCurrent()
    }

    @Test fun `a refused creation opens nothing and the next accepted one of the same title opens its page`() =
        runTest(dispatcher) {
            val ordinary = FakeCollections()
            val shared = BringFixture()
            val own = BringFixture()
            val rows: List<Triple<String, CollectionViewModel, (Boolean) -> Unit>> = listOf(
                Triple(
                    "ordinary",
                    CollectionViewModelFactory(ordinary, ordinary)
                        .collectionViewModel(CollectionTarget.Whole("projects", null)),
                    { refused -> ordinary.createAnswer = answerOf(refused) },
                ),
                Triple(
                    "shared project",
                    shared.factory().collectionViewModel(CollectionTarget.OfItem("projects", "parent", "p-shared")),
                    { refused -> shared.reads.createAnswer = answerOf(refused) },
                ),
                Triple(
                    "health record of a shared project",
                    own.factory()
                        .collectionViewModel(CollectionTarget.OfItem("healthRecords", "projects", "p-shared")),
                    { refused -> own.copies.createRefusal = FailureKind.REJECTED.takeIf { refused } },
                ),
            )
            rows.forEach { (name, vm, serverRefuses) ->
                val effects = effectsOf(vm)

                serverRefuses(true)
                create(vm)
                assertEquals(listOf<CollectionEffect>(CollectionEffect.CreateRefused), effects, name)
                assertEquals(Failed(FailureKind.REJECTED), vm.state.value.writeFailure, name)

                serverRefuses(false)
                create(vm)
                // A health record is opened once the question about it is answered.
                vm.onAction(CollectionAction.DismissBring)
                runCurrent()
                assertEquals(2, effects.size, name)
                assertEquals(true, effects.last() is CollectionEffect.OpenItem, name)
                vm.close()
            }
        }

    private fun answerOf(refused: Boolean): suspend () -> RepositoryResult<CollectionItem> = {
        if (refused) {
            RepositoryResult.Failure(FailureKind.REJECTED)
        } else {
            RepositoryResult.Content(projectItem("new", "Garden"))
        }
    }

    @Test fun `a list of a filter that names no relation to set offers no new item and no upload`() =
        runTest(dispatcher) {
            val fake = FakeCollections()
            val factory = CollectionViewModelFactory(fake, fake)
            listOf("projects", "files").forEach { key ->
                val filter = FilterTree("""{"type":"relation_path_contains","path":["a","b"],"value":"x"}""")
                val vm = factory.collectionViewModel(CollectionTarget.Matching(key, null, filter.json, null))
                runCurrent()

                assertFalse(vm.state.value.canCreate, key)
                assertFalse(vm.state.value.canUpload, key)
                vm.close()
            }
        }

    private fun text(key: String, system: Boolean = true) =
        CollectionProperty("id-$key", key, key, PropertyKind.TEXT, emptyList(), null, system, true)

    /** Every text the system writes, the sender of an email and one a person gave the name of a system one. */
    private val database = eventsDb.copy(
        properties = eventsDb.properties + INTERNAL_KEYS.map { text(it) } + text("sender") +
            CollectionProperty("id-own", "ownSeries", "seriesId", PropertyKind.TEXT, emptyList(), null, false, true) +
            CollectionProperty("id-link", "link", "Link", PropertyKind.URL, emptyList(), null, true, true),
    )

    private val item = CollectionItem(
        "e1",
        database.id,
        (INTERNAL_KEYS + "sender" + "ownSeries").associateWith { FieldValue.Text("value-$it") } +
            ("name" to FieldValue.Text("Standup")) +
            ("link" to FieldValue.Text("https://meet.example/a")),
        emptyMap(),
        "2026-10-01",
        "v1",
    )

    private fun fakeWithItem() = FakeCollections().apply {
        schemaAnswer = { RepositoryResult.Content(CollectionSchema("2026-10-16", listOf(database))) }
        queryAnswer = { _, _ -> page(item) }
        itemAnswer = { RepositoryResult.Content(item) }
    }

    @Test fun `the texts the system writes for itself show in no row, table or page`() = runTest(dispatcher) {
        val fake = fakeWithItem()
        val factory = CollectionViewModelFactory(fake, fake)
        val list = factory.collectionViewModel(CollectionTarget.Whole("events", null))
        runCurrent()
        val shown = list.state.value.sections.flatMap { it.rows }.single().subtitle
        list.onAction(CollectionAction.Table.Show)
        runCurrent()
        val columns = assertNotNull(list.state.value.table).columns.map { it.propertyKey }
        val page = factory.itemViewModel("e1", "events")
        runCurrent()
        val fields = page.state.value.fields.map { it.propertyKey }

        INTERNAL_KEYS.forEach { key ->
            assertFalse(FieldContent.Text("value-$key") in shown, "row $key")
            assertFalse(key in columns, "table $key")
            assertFalse(key in fields, "page $key")
        }
        listOf("sender", "ownSeries").forEach { key ->
            assertEquals(true, key in columns, "table $key")
            assertEquals(true, key in fields, "page $key")
        }
        assertEquals(true, FieldContent.Text("value-sender") in shown, "row sender $shown")
        assertEquals(true, "link" in fields, "page link of a transcript")
        list.close()
        page.close()
    }
}
