package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.RepositoryResult
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals

/** A screen restored at launch, before the window has learned which app modules are on. */
@OptIn(ExperimentalCoroutinesApi::class)
class AppModulesWaitTest : MainDispatcherTest() {
    private val fake = FakeCollections()
    private val loaded = MutableStateFlow(false)
    private val factory = CollectionViewModelFactory(fake, fake, modulesLoaded = loaded)

    @Test fun `a page that is not found is read again once the app modules are known`() = runTest(dispatcher) {
        fake.schemaAnswer = { RepositoryResult.Content(testSchema.copy(databases = emptyList())) }
        val collection = factory.collectionViewModel(CollectionTarget.Whole("projects", null))
        val item = factory.itemViewModel("p1", "projects")
        runCurrent()
        assertEquals(CollectionPhase.LOADING, collection.state.value.phase)
        assertEquals(ItemPhase.LOADING, item.state.value.phase)

        fake.schemaAnswer = { RepositoryResult.Content(testSchema) }
        fake.queryAnswer = { _, _ -> page(projectItem("p1", "Alpha")) }
        fake.itemAnswer = { RepositoryResult.Content(projectItem("p1", "Alpha")) }
        loaded.value = true
        runCurrent()
        assertEquals(CollectionPhase.CONTENT, collection.state.value.phase)
        assertEquals(ItemPhase.CONTENT, item.state.value.phase)
        collection.close()
        item.close()
    }

    @Test fun `a page that stays missing says so when the app modules do not come in time`() = runTest(dispatcher) {
        val item = factory.itemViewModel("p1", "projects")
        advanceTimeBy(APP_MODULES_WAIT_MILLIS + 1)
        runCurrent()
        assertEquals(ItemPhase.ERROR to FailureKind.NOT_FOUND, item.state.value.let { it.phase to it.failure })
        assertEquals(2, fake.itemReads)
        item.close()
    }

    @Test fun `any other failure and one after the app modules are known are told at once`() = runTest(dispatcher) {
        fake.itemAnswer = { failure(FailureKind.UNAVAILABLE) }
        val offline = factory.itemViewModel("p1", "projects")
        runCurrent()
        assertEquals(FailureKind.UNAVAILABLE, offline.state.value.failure)
        loaded.value = true
        fake.itemAnswer = { failure(FailureKind.NOT_FOUND) }
        fake.itemReads = 0
        val missing = factory.itemViewModel("p1", "projects")
        runCurrent()
        assertEquals(FailureKind.NOT_FOUND, missing.state.value.failure)
        assertEquals(1, fake.itemReads)
        offline.close()
        missing.close()
    }
}
