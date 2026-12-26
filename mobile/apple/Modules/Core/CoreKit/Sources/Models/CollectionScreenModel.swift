import Foundation

public enum CollectionPhase: Equatable, Sendable {

    case loading, content, empty, error
}

/// How a collection is laid out: rows, tiles, or one column per status.
public enum CollectionLayout: Equatable, Sendable, Hashable {

    case list, gallery, board
}

/// What a collection can be ordered by.
public enum SortAxis: Equatable, Sendable, Hashable {

    case title, date, group, created
}

public enum SectionKind: Equatable, Sendable {

    case none, option, day, month, letter, past, noValue
    /// The items holding none of the values the list is sectioned by (a project without a tag); its key is empty.
    case unsorted
}

public struct CollectionHeader: Equatable, Sendable {

    public let databaseId: String
    public let key: String?
    public let name: String
    public let icon: String?
    public let color: String?
    public let searchPlaceholder: String?

    public init(
        databaseId: String,
        key: String?,
        name: String,
        icon: String?,
        color: String?,
        searchPlaceholder: String?
    ) {
        self.databaseId = databaseId
        self.key = key
        self.name = name
        self.icon = icon
        self.color = color
        self.searchPlaceholder = searchPlaceholder
    }
}

public struct QuickFilterChip: Equatable, Sendable, Identifiable {

    public let key: String
    public let label: String

    public var id: String { key }

    public init(key: String, label: String) {
        self.key = key
        self.label = label
    }
}

/// An order the person can pick; `name` is the name of the property it orders by.
public struct SortChoice: Equatable, Sendable, Identifiable {

    public let axis: SortAxis
    public let name: String

    public var id: SortAxis { axis }

    public init(axis: SortAxis, name: String) {
        self.axis = axis
        self.name = name
    }
}

/// One item of a list: its title, status, date and the few values that say what it is.
public struct CollectionRow: Equatable, Sendable, Identifiable {

    public let id: String
    public let title: String
    public let group: FieldOption?
    public let date: String?
    public let subtitle: [FieldContent]
    public let fileType: String?
    /// The person's own stars (1 to 5) of a book, a film or the like; nil without any.
    public let rating: Int?
    /// The name of the subproject the item comes from, in a list of a project's subprojects' items when the item is
    /// tied to a project below it and not to the project itself; nil otherwise.
    public let subproject: String?
    /// The `#RRGGBB` colour of `subproject`, when it has one.
    public let subprojectColor: String?
    /// The `#RRGGBB` colour the item was given, as a project is; nil for an item without one.
    public let color: String?
    /// The shared project it is in; nil for a personal one.
    public let spaceId: String?
    /// It is the root of a shared project.
    public let isShared: Bool
    /// The person can only read it.
    public let readOnly: Bool

    public init(
        id: String,
        title: String,
        group: FieldOption?,
        date: String?,
        subtitle: [FieldContent],
        fileType: String?,
        rating: Int? = nil,
        subproject: String? = nil,
        subprojectColor: String? = nil,
        color: String? = nil,
        spaceId: String? = nil,
        isShared: Bool = false,
        readOnly: Bool = false
    ) {
        self.id = id
        self.title = title
        self.group = group
        self.date = date
        self.subtitle = subtitle
        self.fileType = fileType
        self.rating = rating
        self.subproject = subproject
        self.subprojectColor = subprojectColor
        self.color = color
        self.spaceId = spaceId
        self.isShared = isShared
        self.readOnly = readOnly
    }
}

/// A group of rows under one heading; `label` is empty for a heading the app words itself (a day, a month).
public struct CollectionSection: Equatable, Sendable, Identifiable {

    public let kind: SectionKind
    public let key: String
    public let label: String
    public let color: String?
    public let rows: [CollectionRow]
    /// The icon of an area section, an SF Symbol name or an emoji; nil when the section has none.
    public let icon: String?
    /// On the all-projects list the same projects nested as the section draws them: a project listed under the project
    /// it lies under, and the subprojects a project brings with it. Empty on every other list, which draws `rows`.
    public let tree: [ProjectTreeRow]

    public var id: String { "\(kind)-\(key)" }

    public init(
        kind: SectionKind,
        key: String,
        label: String,
        color: String?,
        rows: [CollectionRow],
        icon: String? = nil,
        tree: [ProjectTreeRow] = []
    ) {
        self.kind = kind
        self.key = key
        self.label = label
        self.color = color
        self.rows = rows
        self.icon = icon
        self.tree = tree
    }
}

public struct FilterOption: Equatable, Sendable, Identifiable {

    public let value: String
    public let label: String
    public let color: String?
    public let count: Int?
    public let selected: Bool

    public var id: String { value }

    public init(value: String, label: String, color: String?, count: Int?, selected: Bool) {
        self.value = value
        self.label = label
        self.color = color
        self.count = count
        self.selected = selected
    }
}

public struct FilterGroup: Equatable, Sendable, Identifiable {

    public let propertyKey: String
    public let name: String
    public let kind: FieldKind
    public let options: [FilterOption]

    public var id: String { propertyKey }

    public init(propertyKey: String, name: String, kind: FieldKind, options: [FilterOption]) {
        self.propertyKey = propertyKey
        self.name = name
        self.kind = kind
        self.options = options
    }
}

/// The filter sheet once it was opened: its groups, or why they are missing.
public struct FilterSheet: Equatable, Sendable {

    public let loading: Bool
    public let failure: Failed?
    public let groups: [FilterGroup]

    public init(loading: Bool, failure: Failed?, groups: [FilterGroup]) {
        self.loading = loading
        self.failure = failure
        self.groups = groups
    }
}

/// Everything one collection screen shows.
public struct CollectionState: Equatable, Sendable {

    public var phase: CollectionPhase
    /// The expected failure behind `.error`; nil for an unexpected one.
    public var failure: FailureKind?
    public var header: CollectionHeader?
    public var search: String
    public var quickFilters: [QuickFilterChip]
    public var selectedQuickFilter: String?
    public var sorts: [SortChoice]
    public var selectedSort: SortAxis?
    public var descending: Bool
    public var layouts: [CollectionLayout]
    public var layout: CollectionLayout
    public var sections: [CollectionSection]
    public var filterSheet: FilterSheet?
    /// True while the list is sectioned by the values of its database's section property (a project's tags) and a
    /// row can be moved between those sections with `.moveToSection`.
    public var sectionsMovable: Bool
    /// The property whose values the sections or the columns of a board are, when moving an item to another one writes
    /// it.
    public var sectionPropertyKey: String?
    public var activeFilterCount: Int
    public var hasMore: Bool
    public var loadingMore: Bool
    public var refreshing: Bool
    public var canCreate: Bool
    public var canUpload: Bool
    public var creating: Bool
    /// A change of the items or the sections is being written or waits to be.
    public var saving: Bool
    public var writeFailure: Failed?
    public var uploadFailure: Failed?
    /// What the whole Projects database, whose projects nest, keeps besides its sections: the "Move under..." choice
    /// and the last refused move. The nested rows are in each section's `tree`.
    public var tree: ProjectTreeView?
    /// The screen is the one of a shared space: no mail, agent, signals, recurrence or habit control.
    public var inSpace: Bool
    /// The member can only read the space: the screen offers no create, edit, trash or reorder.
    public var readOnly: Bool
    /// The collection as a table, once the screen asked for one with `.table(.show)`.
    public var table: CollectionTable?
    /// The offer to close the active projects below one that was set to done or archived from the table, until it is
    /// answered with `.table(.subprojects(_))`.
    public var closeOffer: CloseOffer?
    /// The names of the shared projects that could not be read.
    public var unavailableProjects: [String]
    /// The move to a project of another tenant that is being asked about or made.
    public var move: ItemMoveView
    /// Why chosen items were not deleted, until `.dismissWriteFailure`.
    public var refusal: LockRefusal?
    /// The question before a new health record is shown at a shared project.
    public var bring: BringQuestion?

    public init(
        phase: CollectionPhase = .loading,
        failure: FailureKind? = nil,
        header: CollectionHeader? = nil,
        search: String = "",
        quickFilters: [QuickFilterChip] = [],
        selectedQuickFilter: String? = nil,
        sorts: [SortChoice] = [],
        selectedSort: SortAxis? = nil,
        descending: Bool = false,
        layouts: [CollectionLayout] = [.list],
        layout: CollectionLayout = .list,
        sections: [CollectionSection] = [],
        filterSheet: FilterSheet? = nil,
        sectionsMovable: Bool = false,
        sectionPropertyKey: String? = nil,
        activeFilterCount: Int = 0,
        hasMore: Bool = false,
        loadingMore: Bool = false,
        refreshing: Bool = false,
        canCreate: Bool = false,
        canUpload: Bool = false,
        creating: Bool = false,
        saving: Bool = false,
        writeFailure: Failed? = nil,
        uploadFailure: Failed? = nil,
        tree: ProjectTreeView? = nil,
        inSpace: Bool = false,
        readOnly: Bool = false,
        table: CollectionTable? = nil,
        closeOffer: CloseOffer? = nil,
        unavailableProjects: [String] = [],
        move: ItemMoveView = ItemMoveView(),
        refusal: LockRefusal? = nil,
        bring: BringQuestion? = nil
    ) {
        self.phase = phase
        self.failure = failure
        self.header = header
        self.search = search
        self.quickFilters = quickFilters
        self.selectedQuickFilter = selectedQuickFilter
        self.sorts = sorts
        self.selectedSort = selectedSort
        self.descending = descending
        self.layouts = layouts
        self.layout = layout
        self.sections = sections
        self.filterSheet = filterSheet
        self.sectionsMovable = sectionsMovable
        self.sectionPropertyKey = sectionPropertyKey
        self.activeFilterCount = activeFilterCount
        self.hasMore = hasMore
        self.loadingMore = loadingMore
        self.refreshing = refreshing
        self.canCreate = canCreate
        self.canUpload = canUpload
        self.creating = creating
        self.saving = saving
        self.writeFailure = writeFailure
        self.uploadFailure = uploadFailure
        self.tree = tree
        self.inSpace = inSpace
        self.readOnly = readOnly
        self.table = table
        self.closeOffer = closeOffer
        self.unavailableProjects = unavailableProjects
        self.move = move
        self.refusal = refusal
        self.bring = bring
    }
}

public enum CollectionAction: Equatable, Sendable {

    case retry
    /// Runs the current query again over the rows on screen, for when the screen appears again.
    case refresh
    /// The text of the search field, sent when the person submits it.
    case search(String)
    case selectQuickFilter(String)
    case selectSort(SortAxis)
    case selectLayout(CollectionLayout)
    case loadMore
    case openItem(id: String)
    /// Sends the move offered in `move`.
    case confirmMove
    case dismissMove
    /// Clears the last failed write and, in the project tree, the last refused move.
    case dismissWriteFailure
    /// Brings what `bring` asks about into the shared project.
    case confirmBring
    /// Writes the person's own link instead, which only they see.
    case linkOnlyForMe
    case dismissBring
    /// Moves the item from the section keyed `fromSection` to the section keyed `toSection` of the property the list
    /// is sectioned by; the unsorted section's key is empty, and moving there clears the property.
    case moveToSection(itemId: String, fromSection: String, toSection: String)
    /// Changes the choice the section keyed `key` stands for (an area of the projects) for every item: a new name, a
    /// colour (`#RRGGBB`), an icon (an SF Symbol name or an emoji) or any of them; nil leaves that part as it is.
    case editSection(key: String, label: String?, color: String?, icon: String?)
    case tree(Tree)
    case table(Table)
    case filter(Filter)
    case write(Write)

    /// The tree of the all-projects page: opening and closing a project, and putting one under another.
    public enum Tree: Equatable, Sendable {

        /// Opens a project that is closed, or closes one that is open; a dimmed project stays open.
        case toggleExpanded(projectId: String)
        /// Puts the project under `parentId` with one write of its parent. A move the tree already shows to be invalid
        /// is not sent but comes back as `ProjectTreeView.refusal`.
        case move(projectId: String, parentId: String)
        /// Puts the project at the top level.
        case clearParent(projectId: String)
        case openMovePicker(projectId: String)
        /// Narrows the choice to the projects whose path holds the text; an empty text shows them all.
        case searchMovePicker(String)
        case closeMovePicker
    }

    /// The filter sheet.
    public enum Filter: Equatable, Sendable {

        case open
        case close
        case toggle(propertyKey: String, value: String)
        case toggleDate(propertyKey: String, preset: String)
        case clear(propertyKey: String)
        case clearAll
    }

    /// Adding to the collection.
    public enum Write: Equatable, Sendable {

        case create(title: String)
        /// Uploads a file, given as Base64 text of its bytes.
        case upload(filename: String, mimeType: String, base64: String)
    }
}

public enum CollectionEffect: Equatable, Sendable {

    case openItem(itemId: String, databaseKey: String?, spaceId: String? = nil)
    /// The new item last asked for was not stored; the state says why in its write failure.
    case createRefused
    /// The collection's app module was switched off: the screen leaves the stack on its own.
    case close
}

public typealias CollectionScreenModel = ScreenModel<CollectionState, CollectionAction, CollectionEffect>

/// Collection screen model for previews and tests; it never starts the Kotlin runtime.
public typealias ScriptedCollectionScreenModel =
    ScriptedScreenModel<CollectionState, CollectionAction, CollectionEffect>
