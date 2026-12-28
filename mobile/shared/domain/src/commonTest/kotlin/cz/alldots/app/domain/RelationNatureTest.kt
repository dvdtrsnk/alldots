package cz.alldots.app.domain

import kotlin.test.Test
import kotlin.test.assertEquals

class RelationNatureTest {
    @Test fun `a relation holds one item only on the side of a system database that names the one`() {
        val expected = mapOf(
            ("tasks" to "project") to false,
            ("tasks" to "parent") to false,
            ("tasks" to "completedInEvent") to false,
            ("tasks" to "people") to true,
            ("tasks" to "subtasks") to true,
            ("projects" to "company") to false,
            ("projects" to "parent") to false,
            ("projects" to "people") to true,
            ("events" to "project") to false,
            ("events" to "calendar") to false,
            ("events" to "company") to true,
            ("events" to "transcript") to true,
            ("transcripts" to "project") to false,
            ("transcripts" to "company") to false,
            ("transcripts" to "event") to false,
            ("transcripts" to "speakers") to true,
            ("calendars" to "account") to false,
            ("calendars" to "events") to true,
            ("folders" to "mailbox") to false,
            ("subscribedEvents" to "calendar") to false,
            ("companies" to "projects") to true,
        )
        for ((relation, several) in expected) {
            val database = nestedProjectsDatabase.copy(key = relation.first)
            assertEquals(several, database.holdsSeveral(relation.second), "$relation")
        }
    }

    @Test fun `the relations of a database a person created are not known`() {
        assertEquals(null, nestedProjectsDatabase.copy(key = null).holdsSeveral("project"))
    }
}
