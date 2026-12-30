package cz.alldots.app.domain

/**
 * The id the server gave what the device made as [id], or that id itself while the server has not answered it. A
 * screen that holds an id of the device asks at every read, as the server may answer while it is open.
 */
fun interface LastingIds {
    suspend fun of(id: String): String

    companion object {
        /** For a reader that holds no id of the device. */
        val Unchanged = LastingIds { it }
    }
}
