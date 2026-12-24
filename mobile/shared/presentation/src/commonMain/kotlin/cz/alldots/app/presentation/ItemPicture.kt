package cz.alldots.app.presentation

/** The picture that stands for an item: the property that holds it and the blob behind it. */
data class ItemPicture(val propertyKey: String, val blobId: String)

private const val REMOVED = "coverRemoved"
private const val IMAGE = "image/"

/** The properties a picture is looked for in: the person's own choice of a cover comes before the one Semp found. */
private val PICTURES = listOf("coverOverride", "cover", "photo")

/** The picture among the values of an item; `null` when it has none or the person took the cover away. */
internal fun pictureAmong(content: (propertyKey: String) -> FieldContent?): ItemPicture? {
    val shown = content(REMOVED) != FieldContent.Flag(true)
    return PICTURES.takeIf { shown }?.firstNotNullOfOrNull { key ->
        (content(key) as? FieldContent.Blob)
            ?.takeIf { it.mimeType.startsWith(IMAGE) }
            ?.let { ItemPicture(key, it.blobId) }
    }
}
