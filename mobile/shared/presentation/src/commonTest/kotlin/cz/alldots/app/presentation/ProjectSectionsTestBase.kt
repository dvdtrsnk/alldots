package cz.alldots.app.presentation

import cz.alldots.app.domain.CollectionDatabase
import cz.alldots.app.domain.CollectionItem
import cz.alldots.app.domain.CollectionQuery
import cz.alldots.app.domain.CollectionSchema
import cz.alldots.app.domain.RepositoryResult
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlin.test.assertNotNull

internal fun CollectionSchema.withDatabase(database: CollectionDatabase) =
    copy(databases = databases.map { if (it.key == database.key) database else it })

internal const val SECTION_A = "OPTION:a"
internal const val SECTION_B = "OPTION:b"
internal const val UNSORTED = "UNSORTED:"

/**
 * What the tests of the all-projects list share: the Projects database as a server that sections it by tag and nests
 * its projects, a few projects, and a way to read the sections the screen would draw. A row reads
 * `[~]id@depth[+|-]`: `~` is a dimmed row, the digit is its depth in the section, and `+` or `-` follow a project that
 * has projects to show below it, closed or open.
 */
@OptIn(ExperimentalCoroutinesApi::class)
abstract class ProjectSectionsTestBase : MainDispatcherTest() {
    protected val fake = FakeCollections()
    protected val work = FakeWork()
    protected val factory = CollectionViewModelFactory(fake, fake, items = work.itemRepository, undo = work.undo)

    /** The projects the "Parent project" subtree names: a parent, its child, its grandchild (done) and a loner. */
    protected val parentProject = treeProject("p1", "Parent project", tags = listOf("a"))
    protected val childProject = treeProject("p2", "Child project", parentId = "p1", tags = listOf("a"))
    protected val grandchildProject =
        treeProject("p3", "Grandchild project", parentId = "p2", status = "done", tags = listOf("b"))
    protected val otherProject = treeProject("p4", "Other project")
    protected val everyone = listOf(parentProject, childProject, grandchildProject, otherProject)

    /** What the quick filter, the search and the filters leave of the projects; the whole list reads [all]. */
    protected var matching: List<CollectionItem> = listOf(parentProject, childProject, otherProject)
    protected var all: List<CollectionItem> = everyone
    protected var database: CollectionDatabase = sectionedProjects

    /** The sections of the start: the parent with its child, and the loner in the unsorted section. */
    protected val startLayout = listOf(SECTION_A to listOf("p1@0-", "p2@1"), UNSORTED to listOf("p4@0"))

    /** A chain of [levels] projects, each under the one before it, all tagged "a". */
    protected fun chain(levels: Int) = (1..levels).map { level ->
        treeProject("l$level", "Level $level", parentId = if (level == 1) null else "l${level - 1}", tags = listOf("a"))
    }

    protected fun isTheWholeList(query: CollectionQuery) = query.expand == listOf("parent")

    protected fun serve() {
        fake.schemaAnswer = { RepositoryResult.Content(testSchema.withDatabase(database)) }
        fake.queryAnswer = { _, query -> page(*(if (isTheWholeList(query)) all else matching).toTypedArray()) }
    }

    protected fun TestScope.open(): CollectionViewModel {
        serve()
        val vm = factory.collectionViewModel(CollectionTarget.Whole("projects", null))
        runCurrent()
        return vm
    }

    private fun ProjectTreeRow.describe() =
        (if (dimmed) "~" else "") + row.id + "@" + depth + (if (childCount > 0) (if (expanded) "-" else "+") else "")

    protected fun CollectionViewModel.layout(): List<Pair<String, List<String>>> =
        state.value.sections.map { section -> "${section.kind}:${section.key}" to section.tree.map { it.describe() } }

    protected fun CollectionViewModel.section(key: String): CollectionSection =
        assertNotNull(state.value.sections.firstOrNull { "${it.kind}:${it.key}" == key })

    protected fun CollectionViewModel.rowOf(sectionKey: String, id: String): ProjectTreeRow =
        assertNotNull(section(sectionKey).tree.firstOrNull { it.row.id == id })

    protected fun CollectionViewModel.refusal() = assertNotNull(state.value.tree).refusal

    protected fun CollectionViewModel.move(projectId: String, parentId: String) {
        onAction(CollectionAction.Tree.Move(projectId, parentId))
    }

    protected fun CollectionViewModel.moveToSection(projectId: String, from: String, to: String) {
        onAction(CollectionAction.MoveToSection(projectId, from, to))
    }
}
