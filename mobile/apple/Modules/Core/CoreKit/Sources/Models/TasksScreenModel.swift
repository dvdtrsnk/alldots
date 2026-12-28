import Foundation

/// The lists of the Tasks screen; `assignedToMe` is the one of a shared space, beside `all`.
public enum TasksTab: Equatable, Hashable, Codable, Sendable, CaseIterable {

    case today
    case planned
    case all
    case assignedToMe
}

/// The groups of a task list, by the day the task is on.
public enum TaskSectionKind: Equatable, Hashable, Sendable {

    case late
    case today
    case tomorrow
    case week
    case later
    case noDate
}

/// Where the Tasks screen starts: a tab and, for the list a project links to, a filter.
public struct TasksStart: Equatable, Hashable, Codable, Sendable {

    public let tab: TasksTab
    public let hideDone: Bool
    public let projectId: String?
    /// Whether the project stands for its subprojects too (true) or only itself ("Only this project").
    public let includeSubprojects: Bool

    public init(
        tab: TasksTab = .today,
        hideDone: Bool = false,
        projectId: String? = nil,
        includeSubprojects: Bool = true
    ) {
        self.tab = tab
        self.hideDone = hideDone
        self.projectId = projectId
        self.includeSubprojects = includeSubprojects
    }
}

/// One task of a list. `date` is the day it is on and `movedFrom` the day it was planned for when that is earlier;
/// both are `yyyy-MM-dd`, times are `HH:mm`.
public struct TaskRow: Equatable, Sendable, Identifiable {

    public let id: String
    public let title: String
    /// The task's notes as written, empty for none.
    public let notes: String
    public let done: Bool
    public let flagged: Bool
    public let date: String?
    public let timeFrom: String?
    public let timeTo: String?
    public let movedFrom: String?
    /// The id of the project the task is in; `nil` without one.
    public let projectId: String?
    public let projectTitle: String?
    /// The project's `#RRGGBB` colour, which its area gives it.
    public let projectColor: String?
    public let repeats: TaskRepeat
    /// The rule of a repeating task, for its label; `nil` when it does not repeat.
    public let repeatRule: RepeatRule?
    /// The task's series is tracked as a habit.
    public let habit: Bool
    public let overdue: Bool
    public let missed: Bool
    /// The person decided not to do the task: a cross where a done task has a check.
    public let skipped: Bool
    /// The task belongs to a project below the one the list is filtered to, whose name `projectTitle` is.
    public let fromSubproject: Bool
    /// How many levels below the top of its group the task is shown: under its parent when that is in the group.
    public let depth: Int
    /// The titles of the tasks the task is a subtask of, the top one first, when it is not shown under its parent.
    public let parentTrail: [String]
    /// Tasks are stored below this one: deleting it deletes them too.
    public let hasSubtasks: Bool
    /// The task can become a subtask of the task shown above it on its level.
    public let canIndent: Bool
    /// The tasks of its group it can be dropped onto to become their subtask.
    public let nestTargets: [String]
    /// The task is a subtask and can move one level up.
    public let canOutdent: Bool
    /// The space a task of a shared space is in; `nil` for a personal task.
    public let spaceId: String?
    /// The task is a viewer's in its space: it does not change.
    public let readOnly: Bool
    /// Tasks with the same key can be below one another; `nil` for one that keeps its place in its tree.
    public let treeKey: String?
    /// The task can be deleted from the list it is shown in.
    public let canDelete: Bool
    /// The row's project is the root of a shared one.
    public let projectShared: Bool
    /// Who a task of a shared project is assigned to, as far as the members list named them.
    public let assignees: [MemberView]

    public init(
        id: String,
        title: String,
        notes: String = "",
        done: Bool = false,
        flagged: Bool = false,
        date: String? = nil,
        timeFrom: String? = nil,
        timeTo: String? = nil,
        movedFrom: String? = nil,
        projectId: String? = nil,
        projectTitle: String? = nil,
        projectColor: String? = nil,
        repeats: TaskRepeat = .never,
        repeatRule: RepeatRule? = nil,
        habit: Bool = false,
        overdue: Bool = false,
        missed: Bool = false,
        skipped: Bool = false,
        fromSubproject: Bool = false,
        depth: Int = 0,
        parentTrail: [String] = [],
        hasSubtasks: Bool = false,
        canIndent: Bool = false,
        nestTargets: [String] = [],
        canOutdent: Bool = false,
        spaceId: String? = nil,
        readOnly: Bool = false,
        treeKey: String? = "",
        canDelete: Bool = true,
        projectShared: Bool = false,
        assignees: [MemberView] = []
    ) {
        self.id = id
        self.title = title
        self.notes = notes
        self.done = done
        self.flagged = flagged
        self.date = date
        self.timeFrom = timeFrom
        self.timeTo = timeTo
        self.movedFrom = movedFrom
        self.projectId = projectId
        self.projectTitle = projectTitle
        self.projectColor = projectColor
        self.repeats = repeats
        self.repeatRule = repeatRule
        self.habit = habit
        self.overdue = overdue
        self.missed = missed
        self.skipped = skipped
        self.fromSubproject = fromSubproject
        self.depth = depth
        self.parentTrail = parentTrail
        self.hasSubtasks = hasSubtasks
        self.canIndent = canIndent
        self.nestTargets = nestTargets
        self.canOutdent = canOutdent
        self.spaceId = spaceId
        self.readOnly = readOnly
        self.treeKey = treeKey
        self.canDelete = canDelete
        self.projectShared = projectShared
        self.assignees = assignees
    }
}

/// A task just moved to the trash, which the person can still bring back; the first of `count` deleted together.
public struct DeletedTask: Equatable, Sendable {

    public let id: String
    public let title: String
    public let count: Int

    public init(id: String, title: String, count: Int = 1) {
        self.id = id
        self.title = title
        self.count = count
    }
}

public struct TaskGroup: Equatable, Sendable, Identifiable {

    public let kind: TaskSectionKind
    public let rows: [TaskRow]
    public var id: TaskSectionKind { kind }

    public init(kind: TaskSectionKind, rows: [TaskRow]) {
        self.kind = kind
        self.rows = rows
    }
}

/// One choice of the filter sheet and the number of tasks it leaves.
public struct TaskFilterOption: Equatable, Sendable, Identifiable {

    public let id: String
    public let title: String
    public let color: String?
    public let count: Int
    /// The names above the project, the top-level project's first, so two projects of one name under different
    /// parents are told apart by their path.
    public let ancestors: [String]
    /// The shared space the project lives in; `nil` for the person's own tenant.
    public let spaceId: String?
    public let isShared: Bool

    /// The names from the top-level project down to this one, itself last.
    public var path: [String] { ancestors + [title] }

    public init(
        id: String,
        title: String,
        color: String? = nil,
        count: Int,
        ancestors: [String] = [],
        spaceId: String? = nil,
        isShared: Bool = false
    ) {
        self.id = id
        self.title = title
        self.color = color
        self.count = count
        self.ancestors = ancestors
        self.spaceId = spaceId
        self.isShared = isShared
    }
}

public enum TasksPhase: Equatable, Sendable {

    case loading
    case content
    /// `nil` for an unexpected failure, which has no typed reason.
    case failure(FailureKind?)
}

/// The Tasks screen: the filter, the search and the tab the person chose, and what they leave of the tasks.
public struct TasksState: Equatable, Sendable {

    public var phase: TasksPhase
    public var tab: TasksTab
    public var hideDone: Bool
    public var projectId: String?
    public var flaggedOnly: Bool
    /// Only the tasks of tracked habits.
    public var habitsOnly: Bool
    /// Whether the Habits app module is on: the habit filter is offered, and a row shows its habit mark, only then.
    public var habitsEnabled: Bool
    /// Whether the chosen project stands for its subprojects too (true) or only itself ("Only this project").
    public var includeSubprojects: Bool
    public var filterActive: Bool
    /// The text the tasks are narrowed to, trimmed; empty for no search.
    public var search: String
    /// A tab whose tasks are still on their way while the list shows the ones it had.
    public var switching: Bool
    /// The day (`yyyy-MM-dd`) a task added here starts on; `nil` is no day.
    public var newTaskDate: String?
    /// A task is being created or changed and the server has not answered yet.
    public var saving: Bool
    public var groups: [TaskGroup]
    public var openCount: Int
    public var projectOptions: [TaskFilterOption]
    public var projectAllCount: Int
    public var matchesNothing: Bool
    /// A write that failed; the list shows what the server holds again.
    public var notice: FailureKind?
    /// The task deleted last, offered back for a moment.
    public var deleted: DeletedTask?
    /// The screen is the one of a shared space: no mail, agent, signals, recurrence or habit control.
    public var inSpace: Bool
    /// The member can only read the space: the screen offers no create, edit, trash or reorder.
    public var readOnly: Bool
    /// The signed-in person.
    public var me: String?
    /// The names of the shared projects whose tasks could not be read and so are not listed.
    public var unavailableProjects: [String]
    public var assignedToMeOnly: Bool
    /// Whether there is a shared project, and so a filter to the tasks assigned to the person.
    public var offersAssignedToMe: Bool
    /// The move of a task to a project of another tenant.
    public var move: ItemMoveView

    public init(
        phase: TasksPhase = .loading,
        tab: TasksTab = .today,
        hideDone: Bool = false,
        projectId: String? = nil,
        flaggedOnly: Bool = false,
        habitsOnly: Bool = false,
        habitsEnabled: Bool = false,
        includeSubprojects: Bool = true,
        filterActive: Bool = false,
        search: String = "",
        switching: Bool = false,
        newTaskDate: String? = nil,
        saving: Bool = false,
        groups: [TaskGroup] = [],
        openCount: Int = 0,
        projectOptions: [TaskFilterOption] = [],
        projectAllCount: Int = 0,
        matchesNothing: Bool = false,
        notice: FailureKind? = nil,
        deleted: DeletedTask? = nil,
        inSpace: Bool = false,
        readOnly: Bool = false,
        me: String? = nil,
        unavailableProjects: [String] = [],
        assignedToMeOnly: Bool = false,
        offersAssignedToMe: Bool = false,
        move: ItemMoveView = ItemMoveView()
    ) {
        self.phase = phase
        self.tab = tab
        self.hideDone = hideDone
        self.projectId = projectId
        self.flaggedOnly = flaggedOnly
        self.habitsOnly = habitsOnly
        self.habitsEnabled = habitsEnabled
        self.includeSubprojects = includeSubprojects
        self.filterActive = filterActive
        self.search = search
        self.switching = switching
        self.newTaskDate = newTaskDate
        self.saving = saving
        self.groups = groups
        self.openCount = openCount
        self.projectOptions = projectOptions
        self.projectAllCount = projectAllCount
        self.matchesNothing = matchesNothing
        self.notice = notice
        self.deleted = deleted
        self.inSpace = inSpace
        self.readOnly = readOnly
        self.me = me
        self.unavailableProjects = unavailableProjects
        self.assignedToMeOnly = assignedToMeOnly
        self.offersAssignedToMe = offersAssignedToMe
        self.move = move
    }
}

public enum TasksAction: Equatable, Sendable {

    case selectTab(TasksTab)
    case toggleHideDone
    case setProject(String?)
    case setFlaggedOnly(Bool)
    case setHabitsOnly(Bool)
    /// Whether the chosen project stands for its subprojects too (true) or only itself; it changes nothing while no
    /// project is chosen.
    case setIncludeSubprojects(Bool)
    case setAssignedToMeOnly(Bool)
    case clearFilters
    /// The text of the search field; an empty text clears the search.
    case search(String)
    case retry
    case refresh
    case toggleDone(taskId: String)
    /// The quick second tap on a task's check mark: the task will not be done.
    case skip(taskId: String)
    case rename(taskId: String, title: String)
    case setNotes(taskId: String, notes: String)
    case flag(taskId: String, flagged: Bool)
    /// Moves the task, with every task below it, to the trash; it is offered back for a moment.
    case delete(taskId: String)
    /// Moves the tasks, each with every task below it, to the trash as one gesture, which one undo takes back.
    case deleteAll(taskIds: [String])
    /// The writes of one gesture, such as the fields of a card that was closed: one undo takes them all back. `shown`
    /// is what the card showed of its task when it was opened, passed when the list shows the task otherwise by now.
    indirect case batch([TasksAction], shown: ShownTask? = nil)
    /// Makes the task a subtask of the task shown above it on its level.
    case indent(taskId: String)
    /// Moves a subtask one level up.
    case outdent(taskId: String)
    /// A new day and times (`nil` is none); an end that does not come after the start is dropped.
    case reschedule(taskId: String, date: String?, timeFrom: String?, timeTo: String?)
    /// `nil` takes the task out of its project.
    case moveToProject(taskId: String, projectId: String?)
    /// The task dragged to the group `section`, between the shown tasks `afterTaskId` and `beforeTaskId` (`nil` at
    /// the group's start or end), or onto the shown task `ontoTaskId`, under which it goes; it takes the day of the
    /// task above it.
    case moveTask(
        taskId: String,
        section: TaskSectionKind,
        afterTaskId: String?,
        beforeTaskId: String?,
        ontoTaskId: String?
    )
    /// The tasks dragged together, in the order they are shown, to one place as `moveTask` says; one undo takes the
    /// whole move back.
    case moveTasks(
        taskIds: [String], section: TaskSectionKind,
        afterTaskId: String?, beforeTaskId: String?, ontoTaskId: String?
    )
    /// A new task; a blank title adds nothing and a start time without a day is dropped. With `openDetails` the
    /// details of the created task open once it is stored.
    case add(
        title: String,
        notes: String,
        date: String?,
        timeFrom: String?,
        projectId: String?,
        flagged: Bool,
        openDetails: Bool,
        assignees: [String]? = nil
    )
    case openDetails(taskId: String)
    /// Assigns a task of a shared project, to nobody when `userIds` is empty.
    case setAssignees(taskId: String, userIds: [String])
    case confirmMove
    case dismissMove
    case dismissNotice
}

public enum TasksEffect: Equatable, Sendable {

    /// Opens the task; a task of a shared space opens in the space `spaceId`.
    case openDetails(taskId: String, spaceId: String? = nil)
    /// A new task whose details are not to open was stored.
    case added
    /// A new task that was not stored, for the person to send again.
    case addRefused(RefusedTask)
}

public typealias TasksScreenModel = ScreenModel<TasksState, TasksAction, TasksEffect>

/// Tasks screen model for previews and tests; it never starts the Kotlin runtime.
public typealias ScriptedTasksScreenModel = ScriptedScreenModel<TasksState, TasksAction, TasksEffect>
