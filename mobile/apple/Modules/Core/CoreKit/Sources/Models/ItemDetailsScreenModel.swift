import Foundation

public enum ItemDetailsPhase: Equatable, Sendable {

    case loading
    case content
    /// `nil` for an unexpected failure, which has no typed reason.
    case failure(FailureKind?)
}

/// Whether the projects and people a person can pick are loaded; they load when the first picker opens.
public enum ChoicesPhase: Equatable, Sendable {

    case idle
    case loading
    case ready
    case failed
}

/// What a member's calendar is to a space event: the one it is synced with, a copy that follows it, or a copy that
/// carries the member's invitation.
public enum ItemBindingRole: Equatable, Sendable {

    case sourceOfTruth
    case observer
    case attendee
}

/// A calendar a space event is bound to; `member` is the member whose calendar it is, `nil` when the members of the
/// space could not be named.
public struct ItemBinding: Equatable, Sendable {

    public let role: ItemBindingRole
    public let member: MemberView?

    public init(role: ItemBindingRole, member: MemberView?) {
        self.role = role
        self.member = member
    }
}

/// The Podrobnosti sheet of a task or an event. Times are `HH:mm` and days `yyyy-MM-dd`. A missing `timeFrom` is an
/// item that lasts all day (`allDay` is only for events). Fields the other kind does not have stay at their empty
/// value.
public struct ItemDetailsState: Equatable, Sendable {

    public var phase: ItemDetailsPhase
    public var kind: ItemKind
    public var title: String
    public var done: Bool
    /// The person decided not to do the task: a cross where a done task has a check.
    public var skipped: Bool
    /// An occurrence of a repeating task that was not done on its day: history, its series goes on from the open one.
    public var missed: Bool
    /// What happened to the task, oldest first; empty for a task that never moved.
    public var history: [ItemHistoryEntry]
    public var description: String
    public var place: String
    public var flagged: Bool
    /// How a task reminds of itself at its time (or at 9:00 without one); always `off` for an event.
    public var reminder: TaskReminder
    public var date: String?
    public var endDate: String?
    public var timeFrom: String?
    public var timeTo: String?
    public var allDay: Bool
    public var lengthMinutes: Int?
    public var repeats: TaskRepeat
    /// The rule of a repeating task, for its label and the custom editor, or of an event's series; `nil` when it does
    /// not repeat.
    public var repeatRule: RepeatRule?
    /// The last day of an event's series, `yyyy-MM-dd`; `nil` for a series without an end.
    public var seriesEnd: String?
    /// An open occurrence of a repeating task, which can move to its next day.
    public var canSkipOccurrence: Bool
    /// A task can be tracked as a habit; an event cannot.
    public var canTrackHabit: Bool
    /// The repeating task is tracked as a habit, which counts its streaks over the days it is scheduled on.
    public var habit: Bool
    /// The habit switch is being saved.
    public var habitSaving: Bool
    public var project: ProjectRef?
    public var people: [EntityRef]
    public var files: [EntityRef]
    public var hostEvents: [EntityRef]
    public var company: EntityRef?
    public var projectLink: ValueLink?
    public var peopleLink: ValueLink?
    public var choices: ChoicesPhase
    /// The projects to pick from, those whose path holds `projectSearch` when it is not blank.
    public var projectChoices: [ProjectRef]
    /// What the project picker was last asked to search for.
    public var projectSearch: String
    public var personChoices: [EntityRef]
    /// A write that failed; the sheet shows what the server holds again.
    public var notice: Failed?
    /// Who an event's meeting invites and how each answered; `nil` for a task, for an event without attendees and
    /// until it is read.
    public var attendance: ItemAttendance?
    /// The person's answer that was sent and that no read has returned yet.
    public var sentAnswer: AttendanceReply?
    /// An occurrence of a repeating event: deleting it asks whether the later occurrences go too.
    public var repeating: Bool
    /// A change of an occurrence of a repeating event waits to be told whether it is for this occurrence alone or for
    /// the later ones too.
    public var askingScope: Bool
    /// The screen is the one of a shared space: no mail, agent, signals, recurrence or habit control.
    public var inSpace: Bool
    /// The member can only read the space: the screen offers no create, edit, trash or reorder.
    public var readOnly: Bool
    /// The members a task of a space is assigned to, by name; empty for an event and outside a space.
    public var assignees: [MemberView]
    /// Who created the item and who last changed it, in a space; nil outside one or when neither is named.
    public var attribution: Attribution?
    /// Minutes before the start an event alerts (`nil` for no alert) and minutes of travel before it (`nil` for none);
    /// of an event of a space, the member's own values, which nobody else sees.
    public var alertMinutes: Int?
    public var travelMinutes: Int?
    /// The member's own answer to an event of a space (`nil` before they gave one) and their private note on it, which
    /// nobody else sees. Empty for a task and outside a space.
    public var response: EventResponse?
    public var privateNote: String
    /// Whether a task or event of a space is in the member's day, by the rule and their own value; `nil` for an item
    /// that is not one of a space, which offers no such switch.
    public var inMyDay: Bool?
    /// Merging a personal event into an event of a space that looks like it.
    public var merge = EventMergeState()
    /// The calendars the event of a space is bound to, the source of truth first; empty for an event with none.
    public var bindings: [ItemBinding] = []
    /// The event has bindings and none follows a calendar as its source of truth any more.
    public var bindingEnded = false
    /// The person's answer to the event is sent through their own calendar, where they hold its invitation.
    public var responseGoesToCalendar = false
    /// The provider of the calendar deleted or cancelled the event.
    public var cancelled = false
    /// The fields the event's calendar holds cannot be edited: a calendar keeps them from the person, or the event of a
    /// space has not said yet whether one does.
    public var bindingReadOnly = false
    /// Why the event's calendar decides; `nil` for a person whose calendar lets them change the event.
    public var calendarLock: EventLock?
    /// The member's own values cover the whole series but the occurrences changed on their own.
    public var ownValuesOfSeries = false
    /// The server refused a change of the event because it is synced with another member's calendar: the last one, or
    /// one made before that waited for the server.
    public var bindingRefused = false
    /// The server refused a change of the event because its calendar decides about it, also one made before.
    public var refusal: LockRefusal?
    /// In a shared project, the person's own people who have no copy there; they are listed after `personChoices`.
    public var ownPersonChoices: [EntityRef] = []
    /// The question before a person of the person's own is brought into the shared project.
    public var bring: BringQuestion?
    /// The IANA name of the space's time zone, which the sheet's days and times are in; `nil` in the personal tenant
    /// and when the person's zone is known to be the same.
    public var timezone: String?
    /// The task this task is a subtask of; `nil` for a task at the top and for an event.
    public var parent: EntityRef?
    /// A task that can have subtasks; a repeating one cannot.
    public var canHaveSubtasks = false
    /// The tasks below the task, each under its parent; empty until `loadSubtasks` asked for them.
    public var subtasks: [SubtaskRow] = []
    /// The calendar of an event.
    public var calendar: EntityRef?
    /// The link of an event.
    public var url = ""
    /// Something the person did in the details is being written; without a connection only until the device has queued
    /// it.
    public var saving = false
    /// Why the repeat of a closed occurrence of a repeating task cannot be changed here; `nil` when it can.
    public var repeatLock: RepeatLock?
    /// Grows whenever another repeat is read, so an editor that is open can name the one it opened with.
    public var repeatRevision = 0
    /// Whether the habit switch is offered.
    public var takesHabitSwitch = true
    /// Whether the person is reminded of the item: not of a task that is not in their day.
    public var offersReminder = true
    /// The move of the item to a project of another tenant.
    public var move = ItemMoveView()
    /// The id the server keeps the item and its page under, which an occurrence gets when a change stores it; `nil`
    /// until the item is read and for an occurrence that is not stored.
    public var storedId: String?

    public init(
        phase: ItemDetailsPhase = .loading,
        kind: ItemKind = .task,
        title: String = "",
        done: Bool = false,
        skipped: Bool = false,
        missed: Bool = false,
        history: [ItemHistoryEntry] = [],
        description: String = "",
        place: String = "",
        flagged: Bool = false,
        reminder: TaskReminder = .off,
        date: String? = nil,
        endDate: String? = nil,
        timeFrom: String? = nil,
        timeTo: String? = nil,
        allDay: Bool = false,
        lengthMinutes: Int? = nil,
        repeats: TaskRepeat = .never,
        repeatRule: RepeatRule? = nil,
        seriesEnd: String? = nil,
        canSkipOccurrence: Bool = false,
        canTrackHabit: Bool = false,
        habit: Bool = false,
        habitSaving: Bool = false,
        project: ProjectRef? = nil,
        people: [EntityRef] = [],
        files: [EntityRef] = [],
        hostEvents: [EntityRef] = [],
        company: EntityRef? = nil,
        projectLink: ValueLink? = nil,
        peopleLink: ValueLink? = nil,
        choices: ChoicesPhase = .idle,
        projectChoices: [ProjectRef] = [],
        projectSearch: String = "",
        personChoices: [EntityRef] = [],
        notice: Failed? = nil,
        attendance: ItemAttendance? = nil,
        sentAnswer: AttendanceReply? = nil,
        repeating: Bool = false,
        askingScope: Bool = false,
        inSpace: Bool = false,
        readOnly: Bool = false,
        assignees: [MemberView] = [],
        attribution: Attribution? = nil,
        alertMinutes: Int? = nil,
        travelMinutes: Int? = nil,
        response: EventResponse? = nil,
        privateNote: String = "",
        inMyDay: Bool? = nil
    ) {
        self.phase = phase
        self.kind = kind
        self.title = title
        self.done = done
        self.skipped = skipped
        self.missed = missed
        self.history = history
        self.description = description
        self.place = place
        self.flagged = flagged
        self.reminder = reminder
        self.date = date
        self.endDate = endDate
        self.timeFrom = timeFrom
        self.timeTo = timeTo
        self.allDay = allDay
        self.lengthMinutes = lengthMinutes
        self.repeats = repeats
        self.repeatRule = repeatRule
        self.seriesEnd = seriesEnd
        self.canSkipOccurrence = canSkipOccurrence
        self.canTrackHabit = canTrackHabit
        self.habit = habit
        self.habitSaving = habitSaving
        self.project = project
        self.people = people
        self.files = files
        self.hostEvents = hostEvents
        self.company = company
        self.projectLink = projectLink
        self.peopleLink = peopleLink
        self.choices = choices
        self.projectChoices = projectChoices
        self.projectSearch = projectSearch
        self.personChoices = personChoices
        self.notice = notice
        self.attendance = attendance
        self.sentAnswer = sentAnswer
        self.repeating = repeating
        self.askingScope = askingScope
        self.inSpace = inSpace
        self.readOnly = readOnly
        self.assignees = assignees
        self.attribution = attribution
        self.alertMinutes = alertMinutes
        self.travelMinutes = travelMinutes
        self.response = response
        self.privateNote = privateNote
        self.inMyDay = inMyDay
    }
}

/// Why the repeat of an occurrence of a repeating task cannot be changed from its details: it is history, and its
/// series is changed from the open occurrence.
public enum RepeatLock: Equatable, Sendable, CaseIterable {

    case done, skipped, missed
}

/// A task below the one the details show, `depth` levels under its direct subtasks. `date` is `yyyy-MM-dd`.
public struct SubtaskRow: Equatable, Sendable, Identifiable {

    public let id: String
    public let title: String
    public let done: Bool
    public let skipped: Bool
    public let date: String?
    public let depth: Int

    public init(
        id: String,
        title: String,
        done: Bool = false,
        skipped: Bool = false,
        date: String? = nil,
        depth: Int = 0
    ) {
        self.id = id
        self.title = title
        self.done = done
        self.skipped = skipped
        self.date = date
        self.depth = depth
    }
}

/// What a line of a task's history says.
public enum ItemHistoryKind: Equatable, Sendable {

    case planned
    case notDone
    case dateChanged
    case timeChanged
    case reopened
    case hosted
    case unhosted
    case done
    case wontDo
}

/// One line of a task's history. `day` is the day it happened on or began, `otherDay` the day a date was moved from
/// or the last day of a run of days not done; `time` is `HH:mm` or `HH:mm-HH:mm`, `nil` for all day.
public struct ItemHistoryEntry: Equatable, Sendable {

    public let kind: ItemHistoryKind
    public let day: String?
    public let otherDay: String?
    public let time: String?
    public let eventName: String?

    public init(
        kind: ItemHistoryKind,
        day: String?,
        otherDay: String? = nil,
        time: String? = nil,
        eventName: String? = nil
    ) {
        self.kind = kind
        self.day = day
        self.otherDay = otherDay
        self.time = time
        self.eventName = eventName
    }
}

public typealias ItemDetailsScreenModel = ScreenModel<ItemDetailsState, ItemDetailsAction, ItemDetailsEffect>

/// Podrobnosti screen model for previews and tests; it never starts the Kotlin runtime.
public typealias ScriptedItemDetailsScreenModel =
    ScriptedScreenModel<ItemDetailsState, ItemDetailsAction, ItemDetailsEffect>
