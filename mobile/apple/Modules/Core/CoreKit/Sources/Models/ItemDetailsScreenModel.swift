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
    public var notice: FailureKind?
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
    /// The member's own values of an event of a space, which nobody else sees: the minutes before its start an alert
    /// comes and travel takes (`nil` for none), their answer to it (`nil` before they gave one) and their private note.
    /// Empty for a task and outside a space.
    public var alertMinutes: Int?
    public var travelMinutes: Int?
    public var response: EventResponse?
    public var privateNote: String
    /// Whether a task or event of a space is in the member's day, by the rule and their own value; `nil` for an item
    /// that is not one of a space, which offers no such switch.
    public var inMyDay: Bool?
    /// Moving a personal event into a space.
    public var sharing: EventSharingState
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
    /// The event's content is the synced calendar's member's to change; the member's own values stay editable.
    public var bindingReadOnly = false
    /// The member's own values cover the whole series but the occurrences changed on their own.
    public var ownValuesOfSeries = false
    /// The server refused a change of the event because it is synced with another member's calendar: the last one, or
    /// one made before that waited for the server.
    public var bindingRefused = false
    /// The IANA name of the space's time zone, which the sheet's days and times are in; `nil` in the personal tenant
    /// and when the person's zone is known to be the same.
    public var timezone: String?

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
        notice: FailureKind? = nil,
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
        inMyDay: Bool? = nil,
        sharing: EventSharingState = EventSharingState()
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
        self.sharing = sharing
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

public enum ItemDetailsAction: Equatable, Sendable {

    case retry
    case dismissNotice
    /// Loads the projects and people a person can pick, once.
    case loadChoices
    /// Narrows the projects to pick from to those whose path ("Parent > Child") holds the text, ignoring case.
    case searchProjects(String)
    case setTitle(String)
    case toggleDone
    /// The quick second tap on the check mark: the task will not be done.
    case skip
    case setDescription(String)
    case setPlace(String)
    case setFlagged(Bool)
    /// How a task reminds of itself at its time; an event and a task without a day ignore it.
    case setReminder(TaskReminder)
    /// A new day; `nil` removes the day (and so the times) of a task. An event always has a day.
    case setDate(String?)
    /// The start switch of a task: on starts at 9:00, off removes start and end.
    case setTimed(Bool)
    /// The end switch of a task: on ends half an hour after the start, off removes the end.
    case setEnded(Bool)
    case setTimeFrom(String)
    case setTimeTo(String)
    /// The all-day switch of an event.
    case setAllDay(Bool)
    /// A preset; `custom` is set with `setRepeatRule`.
    case setRepeat(TaskRepeat)
    /// A rule the person composed in the custom repeat editor.
    case setRepeatRule(RepeatRule)
    /// Moves a repeating task to its next day without keeping this one, unlike `skip` (won't do).
    case skipOccurrence
    /// Tracks the repeating task as a habit, or stops; a task that does not repeat starts repeating every day.
    case setHabit(Bool)
    /// The last day of a repeating event's series; `nil` repeats it without an end.
    case setSeriesEnd(String?)
    /// The answer to `askingScope`: the change waiting for it is for this occurrence alone or the later ones too.
    case applyScope(CalendarChangeScope)
    /// The question of `askingScope` was cancelled: the change waiting for it is dropped.
    case cancelScope
    /// `nil` is no project.
    case selectProject(String?)
    case togglePerson(String)
    case removeFile(String)
    /// Assigns a task of a space to exactly these members (user ids), from the member picker; none clears it.
    case setAssignees([String])
    /// The member's own alert before an event of a space, in minutes; `nil` for none.
    case setAlert(Int?)
    /// The member's own travel time before an event of a space, in minutes; `nil` for none.
    case setTravel(Int?)
    /// The member's own answer to an event of a space; `nil` takes it back.
    case setResponse(EventResponse?)
    /// The member's private note on an event of a space.
    case setPrivateNote(String)
    /// Puts a task or event of a space in the member's day or takes it out of it, as the member's own choice.
    case setInMyDay(Bool)
    /// Stops the project or the people following their source.
    case unlink(LinkedValue)
    /// Makes the project or the people follow their source again.
    case relink(LinkedValue)
    /// Moves the item to the trash.
    case delete
    /// Deletes an occurrence of a repeating event and every later one.
    case deleteFollowing
    /// Answers an event's meeting: with `onlyOccurrence` this occurrence of a recurring event alone, else the whole
    /// meeting. An event that is not recurring is always answered whole.
    case answerAttendance(AttendanceReply, onlyOccurrence: Bool)
    /// Invites people to an event's meeting: with `onlyOccurrence` this occurrence of a recurring event alone, else
    /// all its events. `mailboxId` is the mailbox an event that invites by mail sends the invitations from.
    case invite([Invitee], onlyOccurrence: Bool, mailboxId: String?)
    /// Removes the attendee with the address, with `onlyOccurrence` from this occurrence alone.
    case removeAttendee(address: String, onlyOccurrence: Bool)
    /// Opens the People item of an attendee.
    case openPerson(String)
    /// Reads the projects of the space, which the share sheet picks one of.
    case loadShareProjects(spaceId: String)
    /// Moves the personal event into the space, under its project when there is one; with `privateDetails` the space
    /// keeps neither the description nor the link.
    case shareToSpace(spaceId: String, projectId: String?, privateDetails: Bool)
    /// Closes the message of the sharing state's refusal.
    case dismissShareRefusal
    /// Merges the personal event into the space event of the proposal.
    case acceptMerge(proposalId: String)
    /// Keeps the personal event and the space event of the proposal apart.
    case dismissMerge(proposalId: String)
    /// Closes the message of the merge state's refusal.
    case dismissMergeRefusal
}

public enum ItemDetailsEffect: Equatable, Sendable {

    /// The item is in the trash: the sheet closes.
    case deleted
    /// Shows the People item `personId`.
    case showPerson(personId: String)
    /// The personal event moved or was merged into the space, where it is the event `eventId`: the sheet closes.
    case sharedToSpace(spaceId: String, eventId: String)
}

public typealias ItemDetailsScreenModel = ScreenModel<ItemDetailsState, ItemDetailsAction, ItemDetailsEffect>

/// Podrobnosti screen model for previews and tests; it never starts the Kotlin runtime.
public typealias ScriptedItemDetailsScreenModel =
    ScriptedScreenModel<ItemDetailsState, ItemDetailsAction, ItemDetailsEffect>
