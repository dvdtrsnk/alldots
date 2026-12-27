package cz.alldots.app.data

import cz.alldots.app.domain.SyncTopic
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

private const val DB = "0d6e3a2c-1111-4c8a-9b7e-000000000001"
private const val SPACE = "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa"
private const val ITEM = "0d6e3a2c-1111-4c8a-9b7e-000000000002"

class SyncFrameTest {
    private val item = """{"type":"invalidate","scope":"item","databaseId":"$DB","itemId":"$ITEM","op":"update",""" +
        """"updatedAt":"2026-11-20T10:00:00.000Z"}"""

    @Test fun `the item and relation and notification and mail thread frames are kept`() {
        val relation = """{"type":"invalidate","scope":"relation","databaseId":"$DB","itemId":"$ITEM",""" +
            """"propertyKey":null,"op":"put"}"""
        val keyedRelation = relation.replace("\"propertyKey\":null", "\"propertyKey\":\"attendees\"")
        val notification = """{"type":"notification","notification":{"id":"n1","userId":"u1",""" +
            """"kind":"calendar_invitation","title":"Invite"}}"""
        assertEquals(SyncFrame.DatabaseChanged(DB, ITEM), parseSyncFrame(item))
        assertEquals(SyncFrame.DatabaseChanged(DB), parseSyncFrame(relation))
        assertEquals(SyncFrame.DatabaseChanged(DB), parseSyncFrame(keyedRelation))
        assertEquals(SyncFrame.Notified("calendar_invitation"), parseSyncFrame(notification))
        assertEquals(
            SyncFrame.MailThreadChanged(ITEM),
            parseSyncFrame("""{"type":"invalidate","scope":"mailThread","threadId":"$ITEM"}"""),
        )
        assertEquals(
            SyncFrame.ApprovalsChanged,
            parseSyncFrame("""{"type":"invalidate","scope":"approvalRequest","approvalRequestId":"$ITEM"}"""),
        )
        assertEquals(
            SyncFrame.Notified("calendar_event_changed"),
            parseSyncFrame(notification.replace("calendar_invitation", "calendar_event_changed")),
        )
    }

    @Test fun `a frame that a page changed is kept with its item and raises the items topic`() {
        val doc = """{"type":"invalidate","scope":"doc","docId":"d1","itemId":"$ITEM","databaseId":"$DB",""" +
            """"lastEditedAt":"2026-11-23T10:00:00.000Z"}"""
        assertEquals(SyncFrame.PageChanged(ITEM), parseSyncFrame(doc))
        assertEquals(setOf(SyncTopic.ITEMS), SyncFrame.PageChanged(ITEM).topics(mapOf(DB to "notes")))
        listOf(
            doc.replace("\"docId\":\"d1\",", ""),
            doc.replace("\"itemId\":\"$ITEM\",", ""),
            doc.replace("\"itemId\":\"$ITEM\"", "\"itemId\":3"),
        ).forEach { raw -> assertNull(parseSyncFrame(raw), raw) }
    }

    @Test fun `frames outside the followed catalog or with a broken field are dropped`() {
        listOf(
            "not json",
            "[]",
            """{"type":"invalidate","scope":"schema","databaseId":"$DB"}""",
            """{"type":"doc:ack","docId":"$DB","clientUpdateId":"x"}""",
            item.replace("\"op\":\"update\"", "\"op\":\"rename\""),
            item.replace("\"databaseId\":\"$DB\"", "\"databaseId\":7"),
            item.replace(",\"updatedAt\":\"2026-11-20T10:00:00.000Z\"", ""),
            """{"type":"invalidate","scope":"relation","databaseId":"$DB","itemId":"$ITEM",""" +
                """"propertyKey":3,"op":"put"}""",
            """{"type":"invalidate","scope":"relation","databaseId":"$DB","itemId":"$ITEM","op":"merge"}""",
            """{"type":"notification","notification":{"id":"n1","kind":"calendar_invitation"}}""",
            """{"type":"notification","notification":"calendar_invitation"}""",
            """{"type":"invalidate","scope":"mailThread"}""",
            """{"type":"invalidate","scope":"mailThread","threadId":42}""",
        ).forEach { raw -> assertNull(parseSyncFrame(raw), raw) }
    }

    @Test fun `a frame raises the topics of its database or notification kind`() {
        val keys = mapOf(
            "c" to "calendars", "e" to "events", "t" to "tasks", "i" to "invitations",
            "m" to "mailboxes", "f" to "folders", "x" to "emails", "h" to "threads", "n" to "notes",
            "p" to "projects", "j" to "journal",
        )
        val calendar = setOf(SyncTopic.CALENDAR)
        val calendarItems = setOf(SyncTopic.CALENDAR, SyncTopic.ITEMS)
        val mail = setOf(SyncTopic.MAIL_ACCOUNTS)
        val items = setOf(SyncTopic.ITEMS)
        mapOf(
            SyncFrame.DatabaseChanged("c") to calendarItems,
            SyncFrame.DatabaseChanged("e") to calendarItems,
            SyncFrame.DatabaseChanged("t") to calendarItems,
            SyncFrame.DatabaseChanged("i") to setOf(SyncTopic.INVITATIONS, SyncTopic.ITEMS),
            SyncFrame.DatabaseChanged("m") to mail,
            SyncFrame.DatabaseChanged("f") to mail,
            SyncFrame.DatabaseChanged("x") to mail,
            SyncFrame.DatabaseChanged("h") to emptySet(),
            SyncFrame.DatabaseChanged("n") to items,
            SyncFrame.DatabaseChanged("p") to items,
            SyncFrame.DatabaseChanged("j") to items,
            SyncFrame.DatabaseChanged("unknown") to items,
            SyncFrame.SummaryChanged to items,
            SyncFrame.Notified("calendar_invitation") to setOf(SyncTopic.INVITATIONS),
            SyncFrame.Notified("calendar_event_added") to calendar,
            SyncFrame.Notified("calendar_event_changed") to calendar,
            SyncFrame.Notified("calendar_event_cancelled") to calendar,
            SyncFrame.Notified("calendar_change_overwritten") to calendar,
            SyncFrame.Notified("mail_sync_error") to mail,
            SyncFrame.Notified("mail_sync_stalled") to mail,
            SyncFrame.Notified("approval_pending") to emptySet(),
            SyncFrame.MailThreadChanged(ITEM) to setOf(SyncTopic.MAIL_THREADS),
            SyncFrame.ApprovalsChanged to setOf(SyncTopic.APPROVALS),
        ).forEach { (frame, topics) -> assertEquals(topics, frame.topics(keys), frame.toString()) }
    }

    @Test fun `space mail frames raise space items without personal mail topics`() {
        val keys = mapOf("threads" to "threads", "emails" to "emails", "tasks" to "tasks")
        val items = setOf(SyncTopic.ITEMS)
        listOf(
            SyncFrame.MailThreadChanged(ITEM), SyncFrame.DatabaseChanged("threads"),
            SyncFrame.DatabaseChanged("emails"),
        ).forEach { frame ->
            assertEquals(items, frame.topics(keys, SPACE), frame.toString())
        }
        val withoutMail = SyncTopic.entries.toSet() - setOf(SyncTopic.MAIL_ACCOUNTS, SyncTopic.MAIL_THREADS)
        assertEquals(withoutMail, SyncFrame.DatabaseChanged("emails").topics(null, SPACE))
        assertEquals(
            SyncFrame.DatabaseChanged("tasks").topics(keys), SyncFrame.DatabaseChanged("tasks").topics(keys, SPACE),
        )
    }

    @Test fun `the inbox card and overview and badge count frames are kept as a summary change`() {
        listOf("inboxCards", "overview", "badgeCounts").forEach { scope ->
            val raw = """{"type":"invalidate","scope":"$scope","op":"created","cardId":"c1"}"""
            assertEquals(SyncFrame.SummaryChanged, parseSyncFrame(raw), raw)
        }
    }

    @Test fun `a frame that an app module was switched is kept and raises every topic`() {
        val raw = """{"type":"invalidate","scope":"appModules"}"""

        assertEquals(SyncFrame.AppModulesChanged, parseSyncFrame(raw))
        assertEquals(SyncFrame.AppModulesChanged, parseSyncFrame(raw.replace("}", ",\"since\":\"2026-12-10\"}")))
        assertEquals(SyncTopic.entries.toSet(), SyncFrame.AppModulesChanged.topics(mapOf(DB to "notes")))
        assertEquals(SyncTopic.entries.toSet(), SyncFrame.AppModulesChanged.topics(null))
    }

    @Test fun `a frame that only looks like the app module one is dropped`() {
        listOf(
            """{"type":"invalidate","scope":"appModule"}""",
            """{"type":"invalidate","scope":"AppModules"}""",
            """{"type":"invalidate","scope":["appModules"]}""",
            """{"type":"invalidate"}""",
            """{"type":"notification","scope":"appModules"}""",
            """{"scope":"appModules"}""",
        ).forEach { raw -> assertNull(parseSyncFrame(raw), raw) }
    }

    @Test fun `without the schema a database change raises every topic`() {
        assertEquals(SyncTopic.entries.toSet(), SyncFrame.DatabaseChanged("e").topics(null))
        assertEquals(setOf(SyncTopic.INVITATIONS), SyncFrame.Notified("calendar_invitation").topics(null))
    }

    @Test fun `the reconnect delay grows from one second to a thirty second ceiling with jitter`() {
        assertEquals(listOf(1_000L, 1_000L, 1_000L, 1_000L), (0..3).map { nextReconnectDelayMillis(it) { 0.0 } })
        assertEquals(
            listOf(1_000L, 2_000L, 4_000L, 8_000L, 16_000L, 30_000L, 30_000L, 30_000L),
            listOf(0, 1, 2, 3, 4, 5, 6, 40).map { nextReconnectDelayMillis(it) { 1.0 } },
        )
        assertEquals(2_500L, nextReconnectDelayMillis(2) { 0.5 })
    }

    @Test fun `the socket address follows the scheme of the server`() {
        assertEquals("wss://s.example/api/sync", socketUrl("https://s.example", "/api/sync"))
        assertEquals("ws://127.0.0.1:8080/api/sync", socketUrl("http://127.0.0.1:8080", "/api/sync"))
    }

    @Test fun `a frame names the space it is of and a frame without one is of the personal tenant`() {
        val spaced = item.replace("{\"type\"", "{\"spaceId\":\"$SPACE\",\"type\"")
        assertEquals(SpaceFrame(SPACE, SyncFrame.DatabaseChanged(DB, ITEM)), parseSpaceFrame(spaced))
        assertEquals(SpaceFrame(null, SyncFrame.DatabaseChanged(DB, ITEM)), parseSpaceFrame(item))
        assertEquals(SyncFrame.DatabaseChanged(DB, ITEM), parseSyncFrame(spaced))
        val schema = """{"spaceId":"$SPACE","type":"invalidate","scope":"schema"}"""
        assertEquals(SpaceFrame(SPACE, null), parseSpaceFrame(schema))
        assertEquals(SpaceFrame(null, null), parseSpaceFrame("not json"))
        val numeric = item.replace("{\"type\"", "{\"spaceId\":7,\"type\"")
        assertEquals(SpaceFrame(null, SyncFrame.DatabaseChanged(DB, ITEM)), parseSpaceFrame(numeric))
    }

    @Test fun `a spaces frame and a moved page are kept and raise what they may have changed`() {
        val spaces = """{"type":"spaces"}"""
        assertEquals(SyncFrame.SpacesChanged, parseSyncFrame(spaces))
        assertEquals(SyncTopic.entries.toSet(), SyncFrame.SpacesChanged.topics(emptyMap()))
        fun moved(target: String) = """{"spaceId":"$SPACE","type":"doc:moved","docId":"d","itemId":"$ITEM",""" +
            """"movedTo":$target}"""
        assertEquals(
            SpaceFrame(SPACE, SyncFrame.DocMoved(ITEM, MovedTo(SPACE))),
            parseSpaceFrame(moved("\"$SPACE\"")),
        )
        assertEquals(SyncFrame.DocMoved(ITEM, MovedTo(null)), parseSyncFrame(moved("null")))
        assertEquals(setOf(SyncTopic.ITEMS), SyncFrame.DocMoved(ITEM, MovedTo(null)).topics(null))
    }

    @Test fun `a moved page with a missing or broken field is dropped`() {
        listOf(
            """{"type":"doc:moved","docId":"d","itemId":"$ITEM"}""",
            """{"type":"doc:moved","itemId":"$ITEM","movedTo":null}""",
            """{"type":"doc:moved","docId":"d","movedTo":null}""",
            """{"type":"doc:moved","docId":7,"itemId":"$ITEM","movedTo":null}""",
            """{"type":"doc:moved","docId":"d","itemId":7,"movedTo":null}""",
            """{"type":"doc:moved","docId":"d","itemId":"$ITEM","movedTo":7}""",
            """{"type":"doc:moved","docId":"d","itemId":"$ITEM","movedTo":"personal"}""",
            """{"type":"doc:moved","docId":"d","itemId":"$ITEM","movedTo":{}}""",
        ).forEach { assertNull(parseSyncFrame(it), it) }
    }
}
