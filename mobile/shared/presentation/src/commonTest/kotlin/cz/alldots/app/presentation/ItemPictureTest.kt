package cz.alldots.app.presentation

import kotlin.test.Test
import kotlin.test.assertEquals

class ItemPictureTest {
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
}
