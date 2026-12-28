package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.JournalPeriod
import cz.alldots.app.domain.JournalPeriodType
import cz.alldots.app.domain.PageBlockType
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.note.NoteDocument
import cz.alldots.app.domain.note.NotePageBlock
import cz.alldots.app.domain.note.NotePageInfo
import cz.alldots.app.domain.note.NotePathStep
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.addJsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertTrue

private const val SUMMARY = """{"docId":"d1","kind":"page","title":"Notes","blocks":[
    {"id":"b1","type":"h1","indent":0,"done":false,"text":"Plan"},
    {"id":"b2","type":"page","indent":0,"done":false,"text":"Trip","pageId":"p9"},
    {"id":"b3","type":"quote","indent":0,"done":false,"text":"**bold**<br>and \\*plain\\*&#x20;"},
    {"id":"b4","type":"divider","indent":0,"done":false,"text":"[site](https://alldots.cz)"}],
    "headings":[],"lastEditedAt":"2026-11-19T08:00:00.000Z","lastEditedBy":null}"""

/** One page as the server serves it both ways: its Markdown and, block by block, the `(type, text, pageId)` listed. */
private const val FORMATTED_PAGE = """<!-- alldots:block id=b0 type=h2 indent=0 toggle=true -->
## **Plan** _and_ `code`

one<br><u>two</u> ~~three~~

> > quoted &#x20;

<!-- alldots:block id=b3 type=callout indent=0 -->
\# not a heading

1\. not a list

[Tr\*ip](alldots://page/p9)

- [x] [link](https://alldots.cz)
  - snake_case \[x\]

<!-- alldots:block id=b8 type=toggle indent=0 -->

Orphan"""
private val FORMATTED_BLOCKS = listOf(
    Triple("h2", "**Plan** _and_ `code`", null),
    Triple("text", "one<br><u>two</u> ~~three~~", null),
    Triple("quote", "> quoted &#x20;", null),
    Triple("callout", "# not a heading", null),
    Triple("text", "1. not a list", null),
    Triple("page", "Tr\\*ip", "p9"),
    Triple("todo", "[link](https://alldots.cz)", null),
    Triple("bullet", "snake_case \\[x\\]", null),
    Triple("toggle", "", null),
    Triple("page", "Orphan", null),
)

class HttpNotePageRepositoryTest {
    private fun repository(recorder: Recorder) =
        HttpNotePageRepository(recorder.api, HttpJournalRepository(recorder.api))

    @Test
    fun theSummaryGivesTheTitleTheServerBlocksInOrderAndTheLastEdit() = runTest {
        val recorder = Recorder { json(SUMMARY) }

        val info = repository(recorder).info("i1")

        assertEquals(
            RepositoryResult.Content(
                NotePageInfo(
                    "Notes",
                    listOf(
                        NotePageBlock("b1", PageBlockType.H1, "Plan"),
                        NotePageBlock("b2", PageBlockType.PAGE, "Trip", "p9"),
                        NotePageBlock("b3", PageBlockType.QUOTE, "bold\nand *plain* "),
                        NotePageBlock("b4", PageBlockType.TEXT, "site"),
                    ),
                    "2026-11-19T08:00:00.000Z",
                ),
            ),
            info,
        )
        assertEquals(HttpMethod.Get, recorder.requests.single().method)
        assertEquals("/api/items/i1/page", recorder.requests.single().url.encodedPath)
    }

    @Test
    fun theSummaryOfAnUnchangedPageListsTheBlocksTheEditorShows() = runTest {
        val summary = buildJsonObject {
            putJsonArray("blocks") {
                FORMATTED_BLOCKS.forEachIndexed { index, (type, text, pageId) ->
                    addJsonObject {
                        put("id", "b$index")
                        put("type", type)
                        put("text", text)
                        if (pageId != null) put("pageId", pageId)
                    }
                }
            }
        }
        val listed = repository(Recorder { json(summary.toString()) })
            .info("i1")
            .let { assertIs<RepositoryResult.Content<NotePageInfo>>(it).value.blocks }
        var next = 0
        val shown = NoteDocument.read(FORMATTED_PAGE) { "n${next++}" }

        assertEquals(shown.size, listed.size)
        listed.zip(shown).forEach { (block, editor) -> assertTrue(block.isShownAs(editor), "$block is not $editor") }
        assertFalse(listed[1].isShownAs(shown[1].copy(type = PageBlockType.QUOTE)))
        assertFalse(listed[1].isShownAs(shown[1].copy(runs = emptyList())))
        assertFalse(listed[5].isShownAs(shown[5].copy(pageId = "p8")))
    }

    @Test
    fun theSummaryOfASubpageLeadsToItFromItsOutermostItem() = runTest {
        val recorder = Recorder {
            json(
                """{"title":"Notes","blocks":[],"breadcrumbs":[
                {"itemId":"d1","title":"","databaseKey":"journal","journal":{"type":"day","period":"2026-12-22"}},
                {"itemId":"p1","title":"Trip","databaseKey":"pages"}]}""",
            )
        }

        val info = repository(recorder).info("p1")

        assertEquals(
            listOf(
                NotePathStep("d1", "", "journal", JournalPeriod(JournalPeriodType.DAY, "2026-12-22")),
                NotePathStep("p1", "Trip", "pages"),
            ),
            assertIs<RepositoryResult.Content<NotePageInfo>>(info).value.path,
        )
    }

    @Test
    fun aSubpageIsMadeFromTheNamedBlockOfItsParent() = runTest {
        val recorder = Recorder {
            json("""{"pages":[{"pageItemId":"p10","docId":"d10","blockId":"b2"}]}""", HttpStatusCode.Created)
        }

        val made = repository(recorder).subpageFromBlock("i1", "b2")

        assertEquals(RepositoryResult.Content("p10"), made)
        assertEquals(HttpMethod.Post, recorder.requests.single().method)
        assertEquals("/api/items/i1/page/subpages", recorder.requests.single().url.encodedPath)
        assertEquals(JsonObject(mapOf("fromBlockIds" to JsonArray(listOf(JsonPrimitive("b2"))))), recorder.bodyJson())
    }

    @Test
    fun aSubpageIsCopiedAndRenamedThroughItsOwnItem() = runTest {
        val recorder = Recorder { json("{}") }

        repository(recorder).duplicateSubpage("p9")
        repository(recorder).rename("p9", "Trip 2")

        assertEquals(
            listOf(HttpMethod.Post to "/api/items/p9/page/duplicate", HttpMethod.Patch to "/api/items/p9/page/title"),
            recorder.requests.map { it.method to it.url.encodedPath },
        )
        assertEquals(JsonObject(mapOf("title" to JsonPrimitive("Trip 2"))), recorder.bodyJson(1))
    }

    @Test
    fun subpagesAreTakenOutOfTheTrashAndOneThatIsNotRestoredIsRefused() = runTest {
        val recorder = Recorder { json("""{"results":[{"id":"p9","status":"restored"}]}""") }

        assertEquals(RepositoryResult.Content(Unit), repository(recorder).restoreSubpages(listOf("p9")))
        assertEquals("/api/trash/restore", recorder.requests.single().url.encodedPath)
        assertEquals(JsonObject(mapOf("itemIds" to JsonArray(listOf(JsonPrimitive("p9"))))), recorder.bodyJson())
        assertEquals(
            RepositoryResult.Failure(FailureKind.REJECTED),
            repository(recorder).restoreSubpages(listOf("p9", "p8")),
        )
    }

    @Test
    fun aRefusedOperationIsAFailureWithItsKind() = runTest {
        val recorder = Recorder { json("""{"error":"not found"}""", HttpStatusCode.NotFound) }

        assertEquals(RepositoryResult.Failure(FailureKind.NOT_FOUND), repository(recorder).duplicateSubpage("p9"))
        assertEquals(RepositoryResult.Failure(FailureKind.NOT_FOUND), repository(recorder).info("i1"))
    }
}
