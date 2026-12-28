package cz.alldots.app.presentation

import cz.alldots.app.domain.BlobRef
import cz.alldots.app.domain.CollectionItem
import cz.alldots.app.domain.CollectionProperty
import cz.alldots.app.domain.FieldValue
import cz.alldots.app.domain.PropertyKind
import cz.alldots.app.domain.RepositoryResult
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

@OptIn(ExperimentalCoroutinesApi::class)
class ItemPictureTest : MainDispatcherTest() {
    private val covered = projectsDb.copy(
        properties = projectsDb.properties +
            property("cover", PropertyKind.IMAGE) +
            property("coverRemoved", PropertyKind.CHECKBOX),
    )
    private val fake = FakeCollections().apply {
        schemaAnswer = { RepositoryResult.Content(testSchema.copy(databases = listOf(covered, peopleDb, filesDb))) }
    }
    private val factory = CollectionViewModelFactory(fake, fake)

    private fun property(key: String, kind: PropertyKind) =
        CollectionProperty("id-$key", key, key, kind, emptyList(), null, system = false, filterable = false)

    private fun coveredItem(id: String, removed: Boolean): CollectionItem {
        val cover = FieldValue.File(BlobRef("blob-$id", 1, "image/png", null))
        return projectItem(id, id, extra = mapOf("cover" to cover, "coverRemoved" to FieldValue.Flag(removed)))
    }

    private fun blob(id: String, type: String = "image/png") = FieldContent.Blob(id, null, type, 1)

    @Test fun `the own cover goes before the found one and a photo comes last`() {
        val cases = listOf(
            mapOf("photo" to blob("p"), "cover" to blob("c"), "coverOverride" to blob("o")) to
                ItemPicture("coverOverride", "o"),
            mapOf("photo" to blob("p"), "cover" to blob("c")) to ItemPicture("cover", "c"),
            mapOf("photo" to blob("p"), "cover" to blob("c", "application/pdf")) to ItemPicture("photo", "p"),
            mapOf("cover" to blob("c"), "coverRemoved" to FieldContent.Flag(false)) to ItemPicture("cover", "c"),
            mapOf("cover" to blob("c"), "coverRemoved" to FieldContent.Flag(true)) to null,
            mapOf("cover" to FieldContent.Empty, "file" to blob("f")) to null,
        )
        for ((values, picture) in cases) assertEquals(picture, pictureAmong(values::get), "$values")
    }

    @Test fun `an opened item has the picture of its cover until the person takes it away`() = runTest(dispatcher) {
        for ((removed, picture) in listOf(false to ItemPicture("cover", "blob-p1"), true to null)) {
            fake.itemAnswer = { RepositoryResult.Content(coveredItem(it, removed)) }
            val vm = factory.itemViewModel("p1", "projects")
            runCurrent()
            assertTrue(vm.state.value.fields.any { it.propertyKey == "cover" })
            assertEquals(picture, vm.state.value.picture, "removed: $removed")
            vm.close()
        }
    }

    @Test fun `a row of the table has the picture of its own item`() = runTest(dispatcher) {
        fake.queryAnswer = { _, _ -> page(coveredItem("p1", removed = false), coveredItem("p2", removed = true)) }
        val vm = factory.collectionViewModel(CollectionTarget.Whole("projects", null))
        vm.onAction(CollectionAction.Table.Show)
        runCurrent()
        assertEquals(
            mapOf("p1" to ItemPicture("cover", "blob-p1"), "p2" to null),
            assertNotNull(vm.state.value.table).rows.associate { it.itemId to it.picture },
        )
        vm.close()
    }
}
