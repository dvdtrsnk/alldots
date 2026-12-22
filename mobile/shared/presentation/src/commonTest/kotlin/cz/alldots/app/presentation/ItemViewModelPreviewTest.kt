package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.RepositoryResult
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull

/** The preview of a file property of the item screen. */
@OptIn(ExperimentalCoroutinesApi::class)
class ItemViewModelPreviewTest : MainDispatcherTest() {
    private val fake = FakeCollections()
    private val factory = CollectionViewModelFactory(fake, fake)

    private fun TestScope.open(hint: String, id: String): ItemViewModel {
        val vm = factory.itemViewModel(id, hint)
        runCurrent()
        return vm
    }

    private fun ItemState.field(key: String) = fields.single { it.propertyKey == key }

    @Test fun `a file is downloaded for a preview and shown as Base64`() = runTest(dispatcher) {
        fake.itemAnswer = { RepositoryResult.Content(fileItem("f1", "Faktura.pdf")) }
        val vm = open(hint = "files", id = "f1")
        assertEquals(
            FieldContent.Blob("blob-f1", "Faktura.pdf", "application/pdf", 2048),
            vm.state.value.field("file").content,
        )
        assertFalse(vm.state.value.field("file").editable)
        vm.onAction(ItemAction.Preview.Load("file"))
        assertEquals(PreviewStatus.LOADING, vm.state.value.preview?.status)
        runCurrent()
        val preview = vm.state.value.preview!!
        assertEquals(PreviewStatus.READY, preview.status)
        assertEquals("AQID", preview.base64)
        assertEquals("image/png", preview.mimeType)
        vm.onAction(ItemAction.Preview.Close)
        assertNull(vm.state.value.preview)
        vm.close()
    }

    @Test fun `a failed download is shown and a property without a file has no preview`() = runTest(dispatcher) {
        fake.itemAnswer = { RepositoryResult.Content(fileItem("f1", "Faktura.pdf")) }
        fake.blobAnswer = { failure(FailureKind.NOT_FOUND) }
        val vm = open(hint = "files", id = "f1")
        vm.onAction(ItemAction.Preview.Load("name"))
        assertNull(vm.state.value.preview)
        vm.onAction(ItemAction.Preview.Load("file"))
        runCurrent()
        assertEquals(PreviewStatus.ERROR, vm.state.value.preview?.status)
        assertEquals(FailureKind.NOT_FOUND, vm.state.value.preview?.failure)
        vm.close()
    }

    @Test fun `closing the preview before the file arrives drops the answer`() = runTest(dispatcher) {
        fake.itemAnswer = { RepositoryResult.Content(fileItem("f1", "Faktura.pdf")) }
        val gate = CompletableDeferred<Unit>()
        fake.blobAnswer = {
            withContext(NonCancellable) {
                gate.await()
            }
            RepositoryResult.Content(cz.alldots.app.domain.BlobContent("a/b", byteArrayOf(1)))
        }
        val vm = open(hint = "files", id = "f1")
        vm.onAction(ItemAction.Preview.Load("file"))
        runCurrent()
        vm.onAction(ItemAction.Preview.Close)
        gate.complete(Unit)
        runCurrent()
        assertNull(vm.state.value.preview)
        vm.close()
    }
}
