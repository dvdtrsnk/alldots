@preconcurrency internal import SharedSDK

/// The Kotlin `TasksViewModel` as a `TasksScreenModel`. Releasing the bridge closes the Kotlin ViewModel.
@MainActor
final class SharedTasksScreenModel {

    // MARK: - Dependencies
    /// Internal so that CoreKitTests can see what an action did to the Kotlin ViewModel's state.
    let viewModel: SharedSDK.TasksViewModel
    private let effectQueue: EffectQueue<TasksEffect>
    let lease: SharedViewModelLease

    // MARK: - Init
    init(_ viewModel: SharedSDK.TasksViewModel) {
        self.viewModel = viewModel
        effectQueue = EffectQueue(collecting: viewModel.effects, Self.effect)
        lease = SharedViewModelLease { viewModel.close() }
    }

    deinit {
        lease.close()
    }
}

// MARK: - Protocol conformance
extension SharedTasksScreenModel: ScreenModel {

    var state: TasksState { Self.state(viewModel.state.value) }

    func states() -> AsyncStream<TasksState> {
        relay(viewModel.state, buffering: .bufferingNewest(1), Self.state)
    }

    func effects() -> AsyncStream<TasksEffect> {
        effectQueue.stream()
    }

    func send(_ action: TasksAction) {
        viewModel.onAction(action: Self.action(action))
    }
}

// MARK: - Mapping
// Pure functions between the Kotlin and the Swift values, internal so that CoreKitTests check every branch with
// Kotlin values they build.
extension SharedTasksScreenModel {

    static func state(_ state: SharedSDK.TasksState) -> TasksState {
        TasksState(
            phase: phase(state),
            tab: TasksTab(state.tab),
            hideDone: state.hideDone,
            projectId: state.projectId,
            flaggedOnly: state.flaggedOnly,
            habitsOnly: state.habitsOnly,
            habitsEnabled: state.habitsEnabled,
            includeSubprojects: state.includeSubprojects,
            filterActive: state.filterActive,
            search: state.search,
            switching: state.switching,
            newTaskDate: state.newTaskDate,
            saving: state.saving,
            groups: state.groups.map(group),
            openCount: Int(state.openCount),
            projectOptions: state.projectOptions.map(option),
            projectAllCount: Int(state.projectAllCount),
            matchesNothing: state.matchesNothing,
            notice: state.notice.map(FailureKind.init),
            deleted: state.deleted.map { DeletedTask(id: $0.id, title: $0.title, count: Int($0.count)) },
            inSpace: state.inSpace,
            readOnly: state.readOnly,
            me: state.me,
            unavailableProjects: state.unavailableProjects,
            assignedToMeOnly: state.assignedToMeOnly,
            offersAssignedToMe: state.offersAssignedToMe,
            move: CoreKit.ItemMoveView(state.move)
        )
    }

    static func start(_ start: TasksStart) -> SharedSDK.TasksStart {
        SharedSDK.TasksStart(
            tab: start.tab.shared,
            hideDone: start.hideDone,
            projectId: start.projectId,
            includeSubprojects: start.includeSubprojects
        )
    }

    static func action(_ action: TasksAction) -> any SharedSDK.TasksAction {
        action.shared
    }

    static func effect(_ effect: any SharedSDK.TasksEffect) -> TasksEffect {
        switch onEnum(of: effect) {
        case .openDetails(let openDetails): .openDetails(taskId: openDetails.taskId, spaceId: openDetails.spaceId)
        case .added: .added
        case .addRefused(let refused): .addRefused(RefusedTask(
            title: refused.task.title,
            notes: refused.task.notes,
            date: refused.task.date,
            timeFrom: refused.task.timeFrom,
            projectId: refused.task.projectId,
            flagged: refused.task.flagged,
            assignees: refused.task.assignees
        ))
        }
    }

    private static func phase(_ state: SharedSDK.TasksState) -> TasksPhase {
        switch state.phase {
        case .loading: .loading
        case .content: .content
        case .error: .failure(state.failure.map(FailureKind.init))
        }
    }

    private static func group(_ group: SharedSDK.TaskGroup) -> TaskGroup {
        TaskGroup(kind: TaskSectionKind(group.kind), rows: group.rows.map(row))
    }

    private static func row(_ row: SharedSDK.TaskRow) -> TaskRow {
        TaskRow(
            id: row.id,
            title: row.title,
            notes: row.notes,
            done: row.done,
            flagged: row.flagged,
            date: row.date,
            timeFrom: row.timeFrom,
            timeTo: row.timeTo,
            movedFrom: row.movedFrom,
            projectId: row.projectId,
            projectTitle: row.projectTitle,
            projectColor: row.projectColor,
            repeats: TaskRepeat(row.repeat),
            repeatRule: row.repeatRule.map(RepeatRule.init),
            habit: row.habit,
            overdue: row.overdue,
            missed: row.missed,
            skipped: row.skipped,
            fromSubproject: row.fromSubproject,
            depth: Int(row.depth),
            parentTrail: row.parentTrail,
            hasSubtasks: row.hasSubtasks,
            canIndent: row.canIndent,
            nestTargets: row.nestTargets,
            canOutdent: row.canOutdent,
            spaceId: row.spaceId,
            readOnly: row.readOnly,
            treeKey: row.treeKey,
            canDelete: row.canDelete,
            projectShared: row.projectShared,
            assignees: row.assignees.map(CoreKit.MemberView.init)
        )
    }

    private static func option(_ option: SharedSDK.TaskFilterOption) -> TaskFilterOption {
        TaskFilterOption(
            id: option.id,
            title: option.title,
            color: option.color,
            count: Int(option.count),
            ancestors: option.ancestors,
            spaceId: option.spaceId,
            isShared: option.isShared
        )
    }
}

// MARK: - Actions
extension TasksAction {

    var shared: any SharedSDK.TasksAction {
        switch self {
        case .selectTab(let tab): SharedSDK.TasksActionSelectTab(tab: tab.shared)
        case .toggleHideDone: SharedSDK.TasksActionToggleHideDone.shared
        case .setProject(let id): SharedSDK.TasksActionSetProject(projectId: id)
        case .setFlaggedOnly(let flagged): SharedSDK.TasksActionSetFlaggedOnly(flaggedOnly: flagged)
        case .setHabitsOnly(let habits): SharedSDK.TasksActionSetHabitsOnly(habitsOnly: habits)
        case .setIncludeSubprojects(let include): SharedSDK.TasksActionSetIncludeSubprojects(include: include)
        case .setAssignedToMeOnly(let only): SharedSDK.TasksActionSetAssignedToMeOnly(only: only)
        case .setAssignees(let id, let userIds): SharedSDK.TasksActionSetAssignees(taskId: id, userIds: userIds)
        case .confirmMove: SharedSDK.TasksActionConfirmMove.shared
        case .dismissMove: SharedSDK.TasksActionDismissMove.shared
        case .clearFilters: SharedSDK.TasksActionClearFilters.shared
        case .search(let text): SharedSDK.TasksActionSearch(text: text)
        case .retry: SharedSDK.TasksActionRetry.shared
        case .refresh: SharedSDK.TasksActionRefresh.shared
        case .toggleDone(let id): SharedSDK.TasksActionToggleDone(taskId: id)
        case .skip(let id): SharedSDK.TasksActionSkipTask(taskId: id)
        case .rename(let id, let title): SharedSDK.TasksActionRename(taskId: id, title: title)
        case .setNotes(let id, let notes): SharedSDK.TasksActionSetNotes(taskId: id, notes: notes)
        case .flag(let id, let flagged): SharedSDK.TasksActionFlagTask(taskId: id, flagged: flagged)
        case .delete(let id): SharedSDK.TasksActionDeleteTask(taskId: id)
        case .deleteAll(let ids): SharedSDK.TasksActionDeleteTasks(taskIds: ids)
        case .batch(let actions, let shown):
            SharedSDK.TasksActionBatch(actions: actions.map(\.shared), shown: shown.map(\.shared))
        case .indent(let id): SharedSDK.TasksActionIndentTask(taskId: id)
        case .outdent(let id): SharedSDK.TasksActionOutdentTask(taskId: id)
        case .reschedule(let id, let date, let timeFrom, let timeTo):
            SharedSDK.TasksActionReschedule(taskId: id, date: date, timeFrom: timeFrom, timeTo: timeTo)
        case .moveToProject(let id, let projectId): SharedSDK.TasksActionMoveToProject(taskId: id, projectId: projectId)
        case .moveTask(let id, let section, let after, let before, let onto):
            SharedSDK.TasksActionMoveTask(
                taskId: id,
                section: section.shared,
                afterTaskId: after,
                beforeTaskId: before,
                ontoTaskId: onto
            )
        case .moveTasks(let ids, let section, let after, let before, let onto):
            SharedSDK.TasksActionMoveTasks(
                taskIds: ids,
                section: section.shared,
                afterTaskId: after,
                beforeTaskId: before,
                ontoTaskId: onto
            )
        case .add(
            let title, let notes, let date, let timeFrom, let projectId, let flagged, let openDetails, let assignees
        ):
            SharedSDK.TasksActionAdd(
                title: title,
                notes: notes,
                date: date,
                timeFrom: timeFrom,
                projectId: projectId,
                flagged: flagged,
                openDetails: openDetails,
                assignees: assignees
            )
        case .openDetails(let id): SharedSDK.TasksActionOpenDetails(taskId: id)
        case .dismissNotice: SharedSDK.TasksActionDismissNotice.shared
        }
    }
}

private extension ShownTask {

    var shared: SharedSDK.ShownTask {
        SharedSDK.ShownTask(
            title: title,
            notes: notes,
            date: date,
            timeFrom: timeFrom,
            timeTo: timeTo,
            projectId: projectId,
            flagged: flagged
        )
    }
}
