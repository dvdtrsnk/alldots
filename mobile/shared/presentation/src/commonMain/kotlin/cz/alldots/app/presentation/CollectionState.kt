package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.LockRefusal
import cz.alldots.app.core.ProjectTreeRefusal

enum class CollectionPhase { LOADING, CONTENT, EMPTY, ERROR }

/** How a collection is laid out: rows, tiles, or one column per status. */
enum class CollectionLayout { LIST, GALLERY, BOARD }

/** What a collection can be ordered by; [CREATED] is the order of an item's creation. */
enum class SortAxis { TITLE, DATE, GROUP, CREATED }

/**
 * What a section of the list is keyed by. [PAST] and [NO_VALUE] carry the server's own headings in the label;
 * [UNSORTED] holds the items with none of the values of the property the list is sectioned by (a project without a
 * tag), and its key is empty.
 */
enum class SectionKind { NONE, OPTION, DAY, MONTH, LETTER, PAST, NO_VALUE, UNSORTED }

/** The collection being shown: [name] and [searchPlaceholder] are in the language of the signed-in person. */
data class CollectionHeader(
    val databaseId: String,
    val key: String?,
    val name: String,
    val icon: String?,
    val color: String?,
    val searchPlaceholder: String?,
)

data class QuickFilterChip(val key: String, val label: String)

/** An order the person can pick; [name] is the name of the property it orders by (empty for [SortAxis.CREATED]). */
data class SortChoice(val axis: SortAxis, val name: String)

/**
 * One item of a list. [group] is the value of the status-like select property, [date] the item's date property,
 * [subtitle] up to three values worth showing under the title, [rating] the person's own stars (1 to 5) of a book,
 * a film or the like, [color] the `#RRGGBB` colour an item such as a project was given.
 */
data class CollectionRow(
    val id: String,
    val title: String,
    val group: OptionView?,
    val date: String?,
    val subtitle: List<FieldContent>,
    val fileType: String?,
    val rating: Int? = null,
    /**
     * The name of the subproject the item comes from, when the list holds a project's subprojects' items and this one
     * is tied to a project below it and not to the project itself; `null` for the project's own items and for any
     * other list. [subprojectColor] is that project's `#RRGGBB` colour when it has one.
     */
    val subproject: String? = null,
    val subprojectColor: String? = null,
    val color: String? = null,
    val spaceId: String? = null,
    /** The root of a shared project. */
    val isShared: Boolean = false,
    val readOnly: Boolean = false,
    /** Whether the person may put it under another parent. */
    val takesNewParent: Boolean = true,
    /** Whether a move of it to another section of this list writes something. */
    val takesNewSection: Boolean = true,
)

/**
 * A group of rows under one heading; [label] is empty for a heading the app words itself (a day, a month). In the
 * list of the whole Projects database, which nests, [tree] holds the rows of the section as the screen draws them: the
 * projects of [rows] with the projects below each shown under it (see [ProjectTreeRow]); [rows] stays the flat list of
 * the projects the section holds. [tree] is empty for every other list and for a section that holds no project.
 */
data class CollectionSection(
    val kind: SectionKind,
    val key: String,
    val label: String,
    val color: String?,
    val rows: List<CollectionRow>,
    /** The icon of an area section: an SF Symbol name or an emoji; `null` for a section without one. */
    val icon: String? = null,
    val tree: List<ProjectTreeRow> = emptyList(),
)

/** One choice of the filter sheet. [count] is `null` where the server counts nothing (a relative date). */
data class FilterOption(
    val value: String,
    val label: String,
    val color: String?,
    val count: Int?,
    val selected: Boolean,
)

data class FilterGroup(
    val propertyKey: String,
    val name: String,
    val kind: FieldKind,
    val options: List<FilterOption>,
)

/** What the filter sheet shows once it was opened: its groups, or why they are missing. */
data class FilterSheet(val loading: Boolean, val failure: Failed?, val groups: List<FilterGroup>)

/**
 * One project of a section of the all-projects page, drawn in a tree. [depth] is 0 for a project that is not under
 * another project shown in the same section, which is a top-level project of the section whatever its place in the
 * tree. [childCount] is the number of projects directly below it that the section shows when it is open, so 0 means no
 * disclosure; [expanded] is whether they are shown now. A [dimmed] project does not match the quick filter, the search
 * or the filters, and is shown only because a project below it does; it is always open. [hasParent] is whether the
 * project lies under another one in the tree, shown in this section or not: only such a project can be put at the top
 * level. [closed] is whether the project is over: done or archived.
 */
data class ProjectTreeRow(
    val row: CollectionRow,
    val depth: Int,
    val childCount: Int,
    val expanded: Boolean,
    val dimmed: Boolean,
    val hasParent: Boolean,
    val closed: Boolean,
)

/** A project a project can be put under, with the names from the top level down to it ("Parent > Child"). */
data class MoveCandidate(
    val id: String,
    val title: String,
    val path: List<String>,
    val spaceId: String? = null,
    val isShared: Boolean = false,
)

/**
 * The "Move under..." choice for the project [projectId], named [title]: every project it may go under (not itself,
 * nothing below it, no system project), in tree order, narrowed to those whose path holds [search]. The top level is
 * not a candidate; it is [CollectionAction.Tree.ClearParent], which [canClearParent] says is something new for the
 * project, because it lies under another one.
 */
data class MovePicker(
    val projectId: String,
    val title: String,
    val canClearParent: Boolean,
    val search: String,
    val candidates: List<MoveCandidate>,
)

/**
 * What the all-projects page keeps besides its sections to nest projects: the "Move under..." choice, if one is open,
 * and [refusal], the last move that was refused for the tree's own reason, which the screen shows until the next move
 * or [CollectionAction.DismissWriteFailure]. It is set for the whole Projects database, whose projects nest, and for
 * no other collection; the projects themselves are the [CollectionSection.tree] of each section.
 */
data class ProjectTreeView(
    val picker: MovePicker?,
    val refusal: ProjectTreeRefusal?,
)

/**
 * Everything one collection screen shows. [sectionsMovable] is true while the list is sectioned by the database's
 * section property (one [SectionKind.OPTION] section per value items hold, then [SectionKind.UNSORTED]) and a row can
 * be moved between those sections with [CollectionAction.MoveToSection]; [sectionPropertyKey] is the property whose
 * values the sections or the columns of a board are, when moving an item to another one writes it; [refreshing] is true
 * while a new query runs over the rows still on screen; [creating] while a new item or an uploaded file is saved;
 * [saving] while a change of the items or the sections is written or waits to be; [writeFailure] is the last write that
 * failed and [uploadFailure] the last upload that did. [tree] is set for the whole Projects database, which nests: its
 * list is still sectioned by the section property, and each section draws its projects as a tree
 * ([CollectionSection.tree]). [table] is set once the screen asked for it ([CollectionAction.Table.Show]). [closeOffer]
 * is made after a change from the table set one project to done or archived while projects below it are still active,
 * until it is answered ([CollectionAction.Table.Subprojects]) or the next such change takes its place.
 */
data class CollectionState(
    val phase: CollectionPhase = CollectionPhase.LOADING,
    val failure: FailureKind? = null,
    val header: CollectionHeader? = null,
    val search: String = "",
    val quickFilters: List<QuickFilterChip> = emptyList(),
    val selectedQuickFilter: String? = null,
    val sorts: List<SortChoice> = emptyList(),
    val selectedSort: SortAxis? = null,
    val descending: Boolean = false,
    val layouts: List<CollectionLayout> = listOf(CollectionLayout.LIST),
    val layout: CollectionLayout = CollectionLayout.LIST,
    val sections: List<CollectionSection> = emptyList(),
    val filterSheet: FilterSheet? = null,
    val sectionsMovable: Boolean = false,
    val sectionPropertyKey: String? = null,
    val activeFilterCount: Int = 0,
    val hasMore: Boolean = false,
    val loadingMore: Boolean = false,
    val refreshing: Boolean = false,
    val canCreate: Boolean = false,
    val canUpload: Boolean = false,
    val creating: Boolean = false,
    val saving: Boolean = false,
    val writeFailure: Failed? = null,
    val uploadFailure: Failed? = null,
    val tree: ProjectTreeView? = null,
    /** The collection is one of a shared space, which offers no mail, agent or mail signals of a project. */
    val inSpace: Boolean = false,
    /** The member can only read: the collection takes no create, upload, move or change of a section. */
    val readOnly: Boolean = false,
    val table: CollectionTable? = null,
    val closeOffer: CloseOffer? = null,
    /** The names of the shared projects that could not be read. */
    val unavailableProjects: List<String> = emptyList(),
    val move: ItemMoveView = ItemMoveView(),
    /** Why chosen items were not deleted, until [CollectionAction.DismissWriteFailure]. */
    val refusal: LockRefusal? = null,
    /** The question before a new health record of the person's own is shown in a shared project. */
    val bring: BringQuestion? = null,
)
