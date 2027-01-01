package cz.alldots.app.presentation

import androidx.lifecycle.viewModelScope
import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.SearchGroupType
import cz.alldots.app.domain.JournalPeriodType
import cz.alldots.app.domain.RecentSearches
import cz.alldots.app.domain.RememberRecentSearch
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SearchAnswer
import cz.alldots.app.domain.SearchEverywhere
import cz.alldots.app.domain.SearchGroup
import cz.alldots.app.domain.Space
import cz.alldots.app.domain.Tenant
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.launch

private const val DEBOUNCE_MILLIS = 250L

/**
 * The search overlay. A newer text or scope supersedes the search before it, so a late answer never replaces a newer
 * one; the recent searches live in [recents], which the overlays of a window share and which are empty once the sign-in
 * this one was opened in ended.
 */
class SearchViewModel internal constructor(
    private val search: SearchEverywhere,
    private val remember: RememberRecentSearch,
    private val recents: RecentSearches,
    lostSpaces: Flow<String> = emptyFlow(),
) : ScreenViewModel<SearchState, SearchAction, SearchEffect>(SearchState(recents = recents.list())) {
    private var query = ""
    private var searchJob: Job? = null
    private var unavailable = emptyList<Space>()

    init {
        viewModelScope.launch { recents.lists.collect { list -> update { it.copy(recents = list) } } }
        viewModelScope.launch {
            lostSpaces.collect { spaceId ->
                unavailable = unavailable.filterNot { it.id == spaceId }
                update { it.withoutSpace(spaceId).copy(unavailableSpaces = unavailable.map { it.project.name }) }
                if (state.value.phase != SearchPhase.RECENTS) startSearch(wait = false)
            }
        }
    }

    override fun onAction(action: SearchAction) {
        if (isClosed) return
        when (action) {
            is SearchAction.QueryChanged -> {
                query = action.text
                startSearch(wait = true)
            }
            is SearchAction.SelectScope -> {
                update { it.copy(scope = action.scope) }
                startSearch(wait = false)
            }
            is SearchAction.Submit -> submit(action.text)
            SearchAction.Retry -> startSearch(wait = false)
            is SearchAction.Open -> open(action.type, action.key)
        }
    }

    private fun submit(text: String) {
        query = text
        remember(text)
        update { it.copy(recents = recents.list()) }
        if (state.value.phase == SearchPhase.SEARCHING) startSearch(wait = false)
    }

    private fun open(type: SearchGroupType, key: String) {
        val group = state.value.groups.firstOrNull { it.type == type }
        val result = group?.results?.firstOrNull { it.key == key } ?: return
        emit(
            SearchEffect.OpenResult(
                type = type,
                itemId = result.itemId,
                threadId = result.threadId,
                databaseKey = result.databaseKey,
                journalPage = result.journalPage(),
                spaceId = result.spaceId,
            ),
        )
    }

    private fun startSearch(wait: Boolean) {
        searchJob?.cancel()
        if (query.isBlank()) {
            unavailable = emptyList()
            update { SearchState(scope = it.scope, recents = recents.list()) }
            return
        }
        update { it.copy(phase = SearchPhase.SEARCHING, failure = null) }
        val scope = state.value.scope
        val text = query
        searchJob = viewModelScope.launch {
            if (wait) delay(DEBOUNCE_MILLIS)
            val result: RepositoryResult<SearchAnswer>? = try {
                search(text, scope)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                null
            }
            ensureActive()
            unavailable = (result as? RepositoryResult.Content)?.value?.unavailableSpaces.orEmpty()
            update { it.after(result) }
        }
    }
}

/** The page of the diary this result is, `null` for any other. */
private fun SearchResultItem.journalPage(): JournalPageRef? {
    val type = JournalPeriodType.entries.firstOrNull { it.wireName == journalType } ?: return null
    return journalPeriod?.let { JournalPageRef(type.toKind(), it) }
}

private fun SearchState.after(result: RepositoryResult<SearchAnswer>?): SearchState = when (result) {
    is RepositoryResult.Content -> copy(
        phase = if (result.value.groups.isEmpty()) SearchPhase.EMPTY else SearchPhase.RESULTS,
        failure = null,
        groups = result.value.groups.map { it.toItem() },
        unavailableSpaces = result.value.unavailableSpaces.map { it.project.name },
    )
    is RepositoryResult.Failure -> failed(result.kind)
    null -> failed(null)
}

private fun SearchState.failed(kind: FailureKind?) =
    copy(phase = SearchPhase.ERROR, failure = kind, groups = emptyList(), unavailableSpaces = emptyList())

/** [this] without the matches of the space [spaceId], which the person is not a member of any more. */
private fun SearchState.withoutSpace(spaceId: String): SearchState = copy(
    groups = groups.mapNotNull { group ->
        val results = group.results.filter { it.spaceId != spaceId }
        val dropped = group.results.size - results.size
        results.takeIf { it.isNotEmpty() }
            ?.let { group.copy(total = (group.total - dropped).coerceAtLeast(it.size), results = it) }
    },
)

private fun SearchGroup.toItem() = SearchGroupItem(
    type = type,
    total = total,
    results = results.map { result ->
        val spaceId = (result.tenant as? Tenant.Space)?.id
        SearchResultItem(
            key = listOfNotNull(spaceId, result.threadId ?: result.itemId.orEmpty()).joinToString(":"),
            itemId = result.itemId,
            threadId = result.threadId,
            databaseKey = result.databaseKey,
            title = result.title,
            subtitle = result.subtitle.map { SearchSubtitleItem(it.kind, it.value, it.itemId) },
            snippet = result.snippet,
            journalType = result.journalType,
            journalPeriod = result.journalPeriod,
            spaceId = spaceId,
            spaceName = result.spaceName,
            isShared = result.shared,
        )
    },
)
