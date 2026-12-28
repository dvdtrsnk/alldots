package cz.alldots.app.domain

import kotlin.test.Test
import kotlin.test.assertEquals

class CollectionWritableTest {
    private fun property(kind: PropertyKind = PropertyKind.TEXT, system: Boolean = false) =
        CollectionProperty("id", "key", "Name", kind, emptyList(), null, system, filterable = false)

    @Test fun `a person writes what is neither the system's nor a file nor computed`() {
        val cases = listOf(
            property() to true,
            property(system = true) to false,
            property(PropertyKind.FILE) to false,
            property(PropertyKind.IMAGE) to false,
        )
        for ((property, writable) in cases) assertEquals(writable, property.isWritable(), property.toString())

        val origins = mapOf(
            ValueKind.OWN to true,
            ValueKind.INHERITED to true,
            ValueKind.INHERITED_BROKEN to true,
            ValueKind.DERIVED to false,
        )
        for ((origin, writable) in origins) assertEquals(writable, property().isWritable(origin), origin.name)
    }
}
