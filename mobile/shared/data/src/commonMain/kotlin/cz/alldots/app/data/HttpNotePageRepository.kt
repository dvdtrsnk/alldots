package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.JournalPeriod
import cz.alldots.app.domain.JournalPeriodType
import cz.alldots.app.domain.JournalRepository
import cz.alldots.app.domain.PageDocument
import cz.alldots.app.domain.PageWrite
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.map
import cz.alldots.app.domain.note.NotePageBlock
import cz.alldots.app.domain.note.NotePageInfo
import cz.alldots.app.domain.note.NotePageRepository
import cz.alldots.app.domain.note.NotePathStep
import io.ktor.http.HttpMethod
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** A block of the summary `GET /api/items/:id/page` answers; [text] is its inline Markdown. */
@Serializable
internal data class NoteBlockDto(
    val id: String,
    val type: String = "",
    val text: String = "",
    val pageId: String? = null,
)

/** The summary `GET /api/items/:id/page` answers, the fields the note editor reads. */
@Serializable
internal data class NotePageInfoDto(
    val title: String = "",
    val blocks: List<NoteBlockDto> = emptyList(),
    val lastEditedAt: String? = null,
    val breadcrumbs: List<NoteBreadcrumbDto>? = null,
)

/** A page `POST /api/items/:id/page/subpages` made. */
@Serializable
internal data class MadeSubpageDto(val pageItemId: String)

/** The answer of `POST /api/items/:id/page/subpages`; a request that waits on the device names no page. */
@Serializable
internal data class MadeSubpagesDto(val pages: List<MadeSubpageDto> = emptyList())

/** One item on the way to a subpage, the subpage last. */
@Serializable
internal data class NoteBreadcrumbDto(
    val itemId: String,
    val title: String = "",
    val databaseKey: String? = null,
    val journal: Journal? = null,
) {
    @Serializable
    data class Journal(val type: String, val period: String)

    fun toStep(): NotePathStep {
        val type = JournalPeriodType.entries.firstOrNull { it.wireName == journal?.type }
        val period = if (type != null && journal != null) JournalPeriod(type, journal.period) else null
        return NotePathStep(itemId, title, databaseKey, period)
    }
}

/**
 * The note editor's page routes. The Markdown read and replace are the Journal's `page.md` routes, so both write
 * pages the same way; the summary and the subpage operations are the item page routes. For an editor, which gives its
 * reader [moved], the summary is read where the item is now; without one a moved item fails it as any other read.
 */
class HttpNotePageRepository(
    private val api: AuthenticatedApi,
    private val markdown: JournalRepository,
    private val moved: MovedItemReads? = null,
) : NotePageRepository {

    override suspend fun read(itemId: String): RepositoryResult<PageDocument> = markdown.page(itemId)

    override fun author(): String? = markdown.author()

    override suspend fun replace(
        itemId: String,
        markdown: String,
        etag: String,
        base: String,
        author: String?,
    ): RepositoryResult<PageWrite> = this.markdown.replacePage(itemId, markdown, etag, base, author)

    override suspend fun info(itemId: String): RepositoryResult<NotePageInfo> =
        moved?.read(itemId) { there -> there.info(itemId) } ?: api.info(itemId)

    private suspend fun AuthenticatedApi.info(itemId: String): RepositoryResult<NotePageInfo> =
        send(HttpMethod.Get, "/api/items/$itemId/page").decode<NotePageInfoDto>().map { page ->
            NotePageInfo(
                page.title,
                page.blocks.map { NotePageBlock.of(it.id, it.type, it.text, it.pageId) },
                page.lastEditedAt,
                page.breadcrumbs.orEmpty().map { it.toStep() },
            )
        }

    override suspend fun subpageFromBlock(itemId: String, blockId: String): RepositoryResult<String?> {
        val body = buildJsonObject { put("fromBlockIds", JsonArray(listOf(JsonPrimitive(blockId)))) }
        return api.send(HttpMethod.Post, "/api/items/$itemId/page/subpages", body = body.toString())
            .decode<MadeSubpagesDto>()
            .map { made -> made.pages.firstOrNull()?.pageItemId }
    }

    override suspend fun duplicateSubpage(pageItemId: String): RepositoryResult<Unit> =
        api.send(HttpMethod.Post, "/api/items/$pageItemId/page/duplicate", body = "{}").ignoreBody()

    override suspend fun restoreSubpages(pageItemIds: List<String>): RepositoryResult<Unit> {
        val body = buildJsonObject { put("itemIds", JsonArray(pageItemIds.map(::JsonPrimitive))) }
        val sent = api.send(HttpMethod.Post, "/api/trash/restore", body = body.toString())
        return when (val answer = sent.decode<AccountRestoreDto>()) {
            is RepositoryResult.Failure -> answer
            is RepositoryResult.Content -> {
                val restored = answer.value.results.filter { it.status == "restored" }.map { it.id }
                if (restored.containsAll(pageItemIds)) {
                    RepositoryResult.Content(Unit)
                } else {
                    RepositoryResult.Failure(FailureKind.REJECTED)
                }
            }
        }
    }

    override suspend fun rename(pageItemId: String, title: String, over: String?): RepositoryResult<Unit> =
        api.send(
            HttpMethod.Patch,
            "/api/items/$pageItemId/page/title",
            body = buildJsonObject { put("title", title) }.toString(),
            shown = over?.let { ShownValues(over = buildJsonObject { put("title", it) }) },
        ).ignoreBody()
}
