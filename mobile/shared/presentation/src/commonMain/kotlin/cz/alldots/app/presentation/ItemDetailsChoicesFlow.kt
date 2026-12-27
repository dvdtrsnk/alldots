package cz.alldots.app.presentation

import cz.alldots.app.core.EntityRef
import cz.alldots.app.core.ProjectRef
import cz.alldots.app.domain.Choices
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.Tenant
import cz.alldots.app.domain.pathMatches
import cz.alldots.app.domain.projectsOf
import cz.alldots.app.domain.then
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch

internal class ItemDetailsChoiceCallbacks(
    val current: () -> Choices?,
    val ownPeople: suspend (String) -> RepositoryResult<List<EntityRef>>,
    val setOwn: (List<EntityRef>) -> Unit,
    val setHandMade: (Boolean) -> Unit,
    val finished: (Choices?) -> Unit,
)

internal class ItemDetailsChoicesFlow(
    private val host: FlowHost<ItemDetailsState, ItemDetailsEffect>,
    private val dependencies: ItemDetailsDependencies,
    private val callbacks: ItemDetailsChoiceCallbacks,
) {
    private var job: Job? = null
    private var searchJob: Job? = null
    private var ownRevision = 0

    suspend fun await() { job?.join() }

    private suspend fun offeredProjects(): RepositoryResult<List<ProjectRef>> {
        val across = dependencies.choices
        val space = across?.own as? Tenant.Space
        if (across == null || space == null) return (across?.catalog ?: dependencies.catalog).projects()
        return across.catalog.projectTree().then { tree ->
            val handMade = tree.ids.none { tree.node(it)?.tenant == space }
            callbacks.setHandMade(handMade)
            (if (handMade) dependencies.catalog else across.catalog).projectsOf(tree, space)
        }
    }

    private fun searchOwn(text: String) {
        ownRevision += 1
        searchJob?.cancel()
        searchJob = host.scope.launch {
            val found = callbacks.ownPeople(text)
            ensureActive()
            when (found) {
                is RepositoryResult.Content -> {
                    callbacks.setOwn(found.value)
                    callbacks.current()?.let(callbacks.finished)
                }
                is RepositoryResult.Failure -> host.update { it.copy(notice = Failed(found.kind)) }
            }
        }
    }

    fun choose(action: ItemDetailsAction) {
        if (action is ItemDetailsAction.SearchOwnPeople) return searchOwn(action.text)
        if (action is ItemDetailsAction.SearchProjects) {
            host.update { it.searching(action.text, callbacks.current()?.projects.orEmpty().writable()) }
            return
        }
        loadChoices()
    }

    private fun loadChoices() {
        if (job?.isActive == true || callbacks.current() != null) return
        host.update { it.copy(choices = ChoicesPhase.LOADING) }
        val revision = ownRevision
        job = host.scope.launch {
            val found = try {
                val projects = offeredProjects()
                val people = dependencies.catalog.people()
                if (projects is RepositoryResult.Content && people is RepositoryResult.Content) {
                    val own = callbacks.ownPeople("")
                    ensureActive()
                    if (own is RepositoryResult.Failure) {
                        host.update { it.copy(notice = Failed(own.kind)) }
                        return@launch callbacks.finished(null)
                    }
                    if (revision == ownRevision && own is RepositoryResult.Content) callbacks.setOwn(own.value)
                    Choices(projects.value, people.value)
                } else {
                    null
                }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                null
            }
            ensureActive()
            callbacks.finished(found)
        }
    }
}

/** The projects the person may put an item into: every one but those they only read. */
internal fun List<ProjectRef>.writable(): List<ProjectRef> = filterNot { it.readOnly }

/** The projects whose path holds [search], ignoring case; every project for a blank search. */
internal fun List<ProjectRef>.matching(search: String): List<ProjectRef> = filter { it.path.pathMatches(search) }

/** The sheet with the project picker narrowed to [search] over [projects]. */
internal fun ItemDetailsState.searching(search: String, projects: List<ProjectRef>): ItemDetailsState =
    copy(projectSearch = search, projectChoices = projects.matching(search))
