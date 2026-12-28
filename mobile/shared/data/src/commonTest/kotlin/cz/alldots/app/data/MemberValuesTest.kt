package cz.alldots.app.data

import cz.alldots.app.core.ItemKind
import cz.alldots.app.domain.FieldValue
import cz.alldots.app.domain.PropertyKind
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.decodeFromJsonElement
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

private const val SPACE_SCHEMA = """{"tenant":{"timezone":"UTC","today":"2026-12-19"},"databases":[
  {"databaseId":"db-tasks","key":"tasks","name":"Tasks","properties":[
    {"id":"p1","type":"title","key":"name","name":"Name"},
    {"id":"p2","type":"member","key":"assignees","name":"Assignees","filterable":true}]}]}"""

private fun json(text: String) = ApiJson.parseToJsonElement(text)

/** The `member` property type: what the schema, an item envelope and a write make of it. */
class MemberValuesTest {
    private val database = ApiJson.decodeFromString<SchemaDto>(SPACE_SCHEMA).toDomain().databases.single()

    @Test fun `the member type of the schema is the member kind and any other unknown type is not`() {
        assertEquals(PropertyKind.MEMBER, propertyKind("member"))
        assertEquals(PropertyKind.MEMBER, database.property("assignees")?.kind)
        assertEquals(PropertyKind.OTHER, propertyKind("members"))
    }

    @Test fun `a member value is the list of user ids and nothing else is a value`() {
        val cases = listOf(
            """["u1","u2"]""" to FieldValue.Members(listOf("u1", "u2")),
            """["u1",3,null,"u2"]""" to FieldValue.Members(listOf("u1", "u2")),
            "[]" to null,
            "null" to null,
            "\"u1\"" to null,
            "{}" to null,
        )
        for ((stored, expected) in cases) {
            assertEquals(expected, decodeValue(PropertyKind.MEMBER, json(stored)), stored)
        }
    }

    @Test fun `members are written as the list of user ids and none clears the property`() {
        assertEquals(
            JsonArray(listOf(JsonPrimitive("u1"), JsonPrimitive("u2"))),
            encodeValue(PropertyKind.MEMBER, FieldValue.Members(listOf("u1", "u2"))),
        )
        assertEquals(JsonNull, encodeValue(PropertyKind.MEMBER, FieldValue.Members(emptyList())))
        assertEquals(JsonNull, encodeValue(PropertyKind.MEMBER, null))
    }

    @Test fun `an item of a collection holds its members and names who created and last changed it`() {
        val full = ApiJson.decodeFromJsonElement<CollectionItemDto>(
            json(
                """{"id":"t1","databaseId":"db-tasks","version":"2","createdBy":"u1","lastEditedBy":"u2",
                   "properties":{"name":"Water","assignees":["u2","u3"]}}""",
            ),
        ).toDomain(database)
        assertEquals(FieldValue.Members(listOf("u2", "u3")), full.values["assignees"])
        assertEquals("u1", full.createdBy)
        assertEquals("u2", full.lastEditedBy)

        val bare = ApiJson.decodeFromJsonElement<CollectionItemDto>(
            json(
                """{"id":"t1","databaseId":"db-tasks","createdBy":null,
                   "properties":{"name":"Water","assignees":null}}""",
            ),
        ).toDomain(database)
        assertNull(bare.values["assignees"])
        assertNull(bare.createdBy)
        assertNull(bare.lastEditedBy)
    }

    @Test fun `a task holds its assignees and names who created and last changed it`() {
        val task = ApiJson.decodeFromJsonElement<ItemDto>(
            json(
                """{"id":"t1","databaseId":"db-tasks","createdBy":"u1","lastEditedBy":null,
                   "properties":{"name":"Water","assignees":["u2","u3"]}}""",
            ),
        ).toWorkItem(ItemKind.TASK)
        assertEquals(listOf("u2", "u3"), task.assignees)
        assertEquals("u1", task.createdBy)
        assertNull(task.lastEditedBy)

        val none = ApiJson.decodeFromJsonElement<ItemDto>(
            json("""{"id":"t1","databaseId":"db-tasks","properties":{"name":"Water","assignees":null}}"""),
        ).toWorkItem(ItemKind.TASK)
        assertEquals(emptyList(), none.assignees)
        assertNull(none.createdBy)
    }
}
