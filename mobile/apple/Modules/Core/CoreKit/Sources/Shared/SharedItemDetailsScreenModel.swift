@preconcurrency internal import SharedSDK

/// The Kotlin `ItemDetailsViewModel` as an `ItemDetailsScreenModel`. Releasing the bridge closes the Kotlin
/// ViewModel.
@MainActor
final class SharedItemDetailsScreenModel {

    // MARK: - Dependencies
    /// Internal so that CoreKitTests can see what an action did to the Kotlin ViewModel's state.
    let viewModel: SharedSDK.ItemDetailsViewModel
    private let effectQueue: EffectQueue<ItemDetailsEffect>
    let lease: SharedViewModelLease

    // MARK: - Init
    init(_ viewModel: SharedSDK.ItemDetailsViewModel) {
        self.viewModel = viewModel
        effectQueue = EffectQueue(collecting: viewModel.effects, Self.effect)
        lease = SharedViewModelLease { viewModel.close() }
    }

    deinit {
        lease.close()
    }
}

// MARK: - Protocol conformance
extension SharedItemDetailsScreenModel: ScreenModel {

    var state: ItemDetailsState { Self.state(viewModel.state.value) }

    func states() -> AsyncStream<ItemDetailsState> {
        relay(viewModel.state, buffering: .bufferingNewest(1), Self.state)
    }

    func effects() -> AsyncStream<ItemDetailsEffect> {
        effectQueue.stream()
    }

    func send(_ action: ItemDetailsAction) {
        viewModel.onAction(action: Self.action(action))
    }
}

// MARK: - Mapping
// Pure functions between the Kotlin and the Swift values, internal so that CoreKitTests check every branch with
// Kotlin values they build.
extension SharedItemDetailsScreenModel {

    static func state(_ state: SharedSDK.ItemDetailsState) -> ItemDetailsState {
        var mapped = content(state)
        mapped.merge = EventMergeState(state)
        mapped.bindings = state.bindings.map(ItemBinding.init)
        mapped.bindingEnded = state.bindingEnded
        mapped.responseGoesToCalendar = state.responseGoesToCalendar
        mapped.cancelled = state.cancelled
        mapped.bindingReadOnly = state.bindingReadOnly
        mapped.calendarLock = state.calendarLock.map(EventLock.init)
        mapped.ownValuesOfSeries = state.ownValuesOfSeries
        mapped.bindingRefused = state.bindingRefused
        mapped.refusal = state.refusal.map(LockRefusal.init)
        mapped.ownPersonChoices = state.ownPersonChoices.map(EntityRef.init)
        mapped.bring = state.bring.map(CoreKit.BringQuestion.init)
        mapped.timezone = state.timezone
        mapped.parent = state.parent.map(EntityRef.init)
        mapped.canHaveSubtasks = state.canHaveSubtasks
        mapped.subtasks = state.subtasks.map(subtask)
        mapped.calendar = state.calendar.map(EntityRef.init)
        mapped.url = state.url
        mapped.saving = state.saving
        mapped.repeatLock = state.repeatLock.map(repeatLock)
        mapped.repeatRevision = Int(state.repeatRevision)
        mapped.takesHabitSwitch = state.takesHabitSwitch
        mapped.offersReminder = state.offersReminder
        mapped.move = CoreKit.ItemMoveView(state.move)
        return mapped
    }

    private static func content(_ state: SharedSDK.ItemDetailsState) -> ItemDetailsState {
        ItemDetailsState(
            phase: phase(state),
            kind: ItemKind(state.kind),
            title: state.title,
            done: state.done,
            skipped: state.skipped,
            missed: state.missed,
            history: state.history.map(ItemHistoryEntry.init),
            description: state.description_,
            place: state.place,
            flagged: state.flagged,
            reminder: TaskReminder(state.reminder),
            date: state.date,
            endDate: state.endDate,
            timeFrom: state.timeFrom,
            timeTo: state.timeTo,
            allDay: state.allDay,
            lengthMinutes: state.lengthMinutes.map { Int(truncating: $0) },
            repeats: TaskRepeat(state.repeat),
            repeatRule: state.repeatRule.map(RepeatRule.init),
            seriesEnd: state.seriesEnd,
            canSkipOccurrence: state.canSkipOccurrence,
            canTrackHabit: state.canTrackHabit,
            habit: state.habit,
            habitSaving: state.habitSaving,
            project: state.project.map(ProjectRef.init),
            people: state.people.map(EntityRef.init),
            files: state.files.map(EntityRef.init),
            hostEvents: state.hostEvents.map(EntityRef.init),
            company: state.company.map(EntityRef.init),
            projectLink: state.projectLink.map(ValueLink.init),
            peopleLink: state.peopleLink.map(ValueLink.init),
            choices: choices(state.choices),
            projectChoices: state.projectChoices.map(ProjectRef.init),
            projectSearch: state.projectSearch,
            personChoices: state.personChoices.map(EntityRef.init),
            notice: state.notice.map(Failed.init),
            attendance: state.attendance.map(ItemAttendance.init),
            sentAnswer: state.sentAnswer.map(AttendanceReply.init),
            repeating: state.repeating,
            askingScope: state.askingScope,
            inSpace: state.inSpace, readOnly: state.readOnly,
            assignees: state.assignees.map(MemberView.init),
            attribution: state.attribution.map(Attribution.init),
            alertMinutes: state.alertMinutes.map { Int(truncating: $0) },
            travelMinutes: state.travelMinutes.map { Int(truncating: $0) },
            response: state.response.map(EventResponse.init),
            privateNote: state.privateNote,
            inMyDay: state.inMyDay?.boolValue, sharing: EventSharingState(state)
        )
    }

    static func action(_ action: ItemDetailsAction) -> any SharedSDK.ItemDetailsAction {
        action.shared
    }

    static func effect(_ effect: any SharedSDK.ItemDetailsEffect) -> ItemDetailsEffect {
        switch onEnum(of: effect) {
        case .deleted: .deleted
        case .showPerson(let effect): .showPerson(personId: effect.personId)
        case .sharedToSpace(let effect): .sharedToSpace(spaceId: effect.spaceId, eventId: effect.eventId)
        case .moved(let effect): .moved(itemId: effect.itemId, spaceId: effect.spaceId)
        }
    }

    private static func repeatLock(_ lock: SharedSDK.RepeatLock) -> RepeatLock {
        switch lock {
        case .done: .done
        case .skipped: .skipped
        case .missed: .missed
        }
    }

    private static func subtask(_ row: SharedSDK.SubtaskRow) -> SubtaskRow {
        SubtaskRow(
            id: row.id,
            title: row.title,
            done: row.done,
            skipped: row.skipped,
            date: row.date,
            depth: Int(row.depth)
        )
    }

    private static func phase(_ state: SharedSDK.ItemDetailsState) -> ItemDetailsPhase {
        switch state.phase {
        case .loading: .loading
        case .content: .content
        case .error: .failure(state.failure.map(FailureKind.init))
        }
    }

    static func choices(_ phase: SharedSDK.ChoicesPhase) -> ChoicesPhase {
        switch phase {
        case .idle: .idle
        case .loading: .loading
        case .ready: .ready
        case .error: .failed
        }
    }
}

// MARK: - Actions
extension ItemDetailsAction {

    var shared: any SharedSDK.ItemDetailsAction {
        switch self {
        case .retry: SharedSDK.ItemDetailsActionRetry.shared
        case .dismissNotice: SharedSDK.ItemDetailsActionDismissNotice.shared
        case .confirmBring: SharedSDK.ItemDetailsActionConfirmBring.shared
        case .linkOnlyForMe: SharedSDK.ItemDetailsActionLinkOnlyForMe.shared
        case .dismissBring: SharedSDK.ItemDetailsActionDismissBring.shared
        case .loadChoices: SharedSDK.ItemDetailsActionLoadChoices.shared
        case .searchProjects(let text): SharedSDK.ItemDetailsActionSearchProjects(text: text)
        case .searchOwnPeople(let text): SharedSDK.ItemDetailsActionSearchOwnPeople(text: text)
        case .setTitle(let title, let shown): SharedSDK.ItemDetailsActionSetTitle(title: title, shown: shown)
        case .toggleDone: SharedSDK.ItemDetailsActionToggleDone.shared
        case .skip: SharedSDK.ItemDetailsActionSkip.shared
        case .setDescription(let text, let shown): SharedSDK.ItemDetailsActionSetDescription(text: text, shown: shown)
        case .setPlace(let text, let shown): SharedSDK.ItemDetailsActionSetPlace(text: text, shown: shown)
        case .setFlagged(let flagged): SharedSDK.ItemDetailsActionSetFlagged(flagged: flagged)
        case .setReminder(let reminder): SharedSDK.ItemDetailsActionSetReminder(reminder: reminder.shared)
        case .setDate(let date): SharedSDK.ItemDetailsActionSetDate(date: date)
        case .setTimed(let timed): SharedSDK.ItemDetailsActionSetTimed(timed: timed)
        case .setEnded(let ended): SharedSDK.ItemDetailsActionSetEnded(ended: ended)
        case .setTimeFrom(let time): SharedSDK.ItemDetailsActionSetTimeFrom(time: time)
        case .setTimeTo(let time): SharedSDK.ItemDetailsActionSetTimeTo(time: time)
        case .setAllDay(let allDay): SharedSDK.ItemDetailsActionSetAllDay(allDay: allDay)
        case .setRepeat(let repeats): SharedSDK.ItemDetailsActionSetRepeat(repeat: repeats.shared)
        case .setRepeatRule(let rule, let revision):
            SharedSDK.ItemDetailsActionSetRepeatRule(
                rule: rule.shared,
                revision: revision.map { KotlinInt(int: Int32($0)) }
            )
        case .skipOccurrence: SharedSDK.ItemDetailsActionSkipOccurrence.shared
        case .setHabit(let tracked): SharedSDK.ItemDetailsActionSetHabit(on: tracked)
        case .setSeriesEnd(let date): SharedSDK.ItemDetailsActionSetSeriesEnd(date: date)
        case .applyScope(let scope): SharedSDK.ItemDetailsActionApplyScope(scope: scope.shared)
        case .cancelScope: SharedSDK.ItemDetailsActionCancelScope.shared
        case .selectProject(let id): SharedSDK.ItemDetailsActionSelectProject(projectId: id)
        case .togglePerson(let id): SharedSDK.ItemDetailsActionTogglePerson(personId: id)
        case .removeFile(let id): SharedSDK.ItemDetailsActionRemoveFile(fileId: id)
        case .setAssignees(let userIds, let shown):
            SharedSDK.ItemDetailsActionSetAssignees(userIds: userIds, shown: shown)
        case .setAlert(let minutes):
            SharedSDK.ItemDetailsActionSetAlert(minutes: minutes.map { KotlinInt(int: Int32($0)) })
        case .setTravel(let minutes):
            SharedSDK.ItemDetailsActionSetTravel(minutes: minutes.map { KotlinInt(int: Int32($0)) })
        case .setResponse(let response): SharedSDK.ItemDetailsActionSetResponse(response: response?.shared)
        case .setPrivateNote(let text): SharedSDK.ItemDetailsActionSetPrivateNote(text: text)
        case .setInMyDay(let enabled): SharedSDK.ItemDetailsActionSetInMyDay(on: enabled)
        case .unlink(let value): SharedSDK.ItemDetailsActionUnlink(value: value.shared)
        case .relink(let value): SharedSDK.ItemDetailsActionRelink(value: value.shared)
        case .setStart(let date, let time): SharedSDK.ItemDetailsActionSetStart(date: date, time: time)
        case .setEnd(let date, let time): SharedSDK.ItemDetailsActionSetEnd(date: date, time: time)
        case .setUrl(let url, let shown): SharedSDK.ItemDetailsActionSetUrl(url: url, shown: shown)
        case .selectCalendar(let id): SharedSDK.ItemDetailsActionSelectCalendar(calendarId: id)
        case .delete: SharedSDK.ItemDetailsActionDelete.shared
        case .deleteFollowing: SharedSDK.ItemDetailsActionDeleteFollowing.shared
        case .answerAttendance(let reply, let onlyOccurrence):
            SharedSDK.ItemDetailsActionAnswerAttendance(reply: reply.shared, onlyOccurrence: onlyOccurrence)
        case .invite(let invitees, let onlyOccurrence, let mailboxId):
            SharedSDK.ItemDetailsActionInvite(
                invitees: invitees.map(\.shared),
                onlyOccurrence: onlyOccurrence,
                mailboxId: mailboxId
            )
        case .removeAttendee(let address, let onlyOccurrence):
            SharedSDK.ItemDetailsActionRemoveAttendee(address: address, onlyOccurrence: onlyOccurrence)
        case .loadSubtasks: SharedSDK.ItemDetailsActionLoadSubtasks.shared
        case .addSubtask(let title): SharedSDK.ItemDetailsActionAddSubtask(title: title)
        case .toggleSubtask(let id): SharedSDK.ItemDetailsActionToggleSubtask(taskId: id)
        case .openPerson(let personId): SharedSDK.ItemDetailsActionOpenPerson(personId: personId)
        case .loadShareProjects(let spaceId): SharedSDK.ItemDetailsActionLoadShareProjects(spaceId: spaceId)
        case .shareToSpace(let spaceId, let projectId, let privateDetails):
            SharedSDK.ItemDetailsActionShareToSpace(
                spaceId: spaceId,
                projectId: projectId,
                privateDetails: privateDetails
            )
        case .dismissShareRefusal: SharedSDK.ItemDetailsActionDismissShareRefusal.shared
        case .acceptMerge(let proposalId): SharedSDK.ItemDetailsActionAcceptMerge(proposalId: proposalId)
        case .dismissMerge(let proposalId): SharedSDK.ItemDetailsActionDismissMerge(proposalId: proposalId)
        case .dismissMergeRefusal: SharedSDK.ItemDetailsActionDismissMergeRefusal.shared
        case .confirmMove: SharedSDK.ItemDetailsActionConfirmMove.shared
        case .dismissMove: SharedSDK.ItemDetailsActionDismissMove.shared
        }
    }
}
