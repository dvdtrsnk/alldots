import Foundation

// MARK: - Invitations

public enum InvitationsPhase: Equatable, Sendable {

    case loading
    case content
    /// `nil` for an unexpected failure, which has no typed reason.
    case failure(FailureKind?)
}

/// Which list the sheet shows: the invitations that wait for an answer, or the answered ones.
public enum InvitationsTab: Equatable, Sendable {

    case pending
    case answered
}

public enum InvitationItemKind: Equatable, Sendable {

    case invite
    case sharedCalendarNotice
}

/// Where an invitation stands; every status but `pending` is an answer.
public enum InvitationItemStatus: Equatable, Sendable {

    case pending
    case accepted
    case tentative
    case declined
    case acknowledged
    case cancelled
}

/// What a person answers; a notice is only acknowledged.
public enum InvitationReply: Equatable, Sendable {

    case accept
    case tentative
    case decline
    case acknowledge
}

/// One invitation. `startsAt` and `endsAt` are ISO instants, `timeZone` the zone to show them in. An all-day one takes
/// place from `firstDay` to `lastDay` (`YYYY-MM-DD`, the same for a single day) in every zone; both are `nil` for a
/// timed one.
public struct InvitationItem: Equatable, Sendable, Identifiable {

    public let id: String
    public let kind: InvitationItemKind
    public let status: InvitationItemStatus
    public let title: String
    public let startsAt: String?
    public let endsAt: String?
    public let timeZone: String?
    public let allDay: Bool
    public let place: String?
    public let organizerName: String?
    public let firstDay: String?
    public let lastDay: String?

    public init(
        id: String,
        kind: InvitationItemKind = .invite,
        status: InvitationItemStatus = .pending,
        title: String,
        startsAt: String? = nil,
        endsAt: String? = nil,
        timeZone: String? = nil,
        allDay: Bool = false,
        place: String? = nil,
        organizerName: String? = nil,
        firstDay: String? = nil,
        lastDay: String? = nil
    ) {
        self.id = id
        self.kind = kind
        self.status = status
        self.title = title
        self.startsAt = startsAt
        self.endsAt = endsAt
        self.timeZone = timeZone
        self.allDay = allDay
        self.place = place
        self.organizerName = organizerName
        self.firstDay = firstDay
        self.lastDay = lastDay
    }
}

/// The invitations sheet: `items` are the ones of the shown `tab`, `pending` how many wait for an answer.
public struct InvitationsState: Equatable, Sendable {

    public var phase: InvitationsPhase
    public var tab: InvitationsTab
    public var items: [InvitationItem]
    public var pending: Int
    public var answering: String?
    public var problem: Bool
    public var problemFailure: FailureKind?

    public init(
        phase: InvitationsPhase,
        tab: InvitationsTab = .pending,
        items: [InvitationItem] = [],
        pending: Int = 0,
        answering: String? = nil,
        problem: Bool = false,
        problemFailure: FailureKind? = nil
    ) {
        self.phase = phase
        self.tab = tab
        self.items = items
        self.pending = pending
        self.answering = answering
        self.problem = problem
        self.problemFailure = problemFailure
    }
}

public enum InvitationsAction: Equatable, Sendable {

    case retry
    case showTab(InvitationsTab)
    case answer(invitationId: String, reply: InvitationReply)
    case dismissProblem
}

public typealias InvitationsScreenModel = ScreenModel<InvitationsState, InvitationsAction, Never>

/// Invitations sheet model for previews and tests; it never starts the Kotlin runtime.
public typealias ScriptedInvitationsScreenModel = ScriptedScreenModel<InvitationsState, InvitationsAction, Never>

// MARK: - New item

public enum NewItemPhase: Equatable, Sendable {

    case loading
    case editing
    case saving
    /// `.rejected` is a form the rules refused before the server was asked; `nil` is an unexpected failure, a server
    /// refusal of a form the rules let through included; any other kind is the typed failure of the save.
    case failed(FailureKind?)
}

public enum NewItemKind: Equatable, Sendable {

    case event
    case task
}

/// What a calendar's name is shown with when another calendar offered has the same name: nothing (`unqualified`),
/// the own calendars' title (`own`), its account's name (`accountName`) or, when that name is missing or another
/// account has it too, its account's address (`accountAddress`). The calendar of a space is always shown with the
/// space's name (`space`).
public enum NewItemCalendarQualifier: Equatable, Sendable {

    case unqualified
    case own
    case accountName
    case accountAddress
    case space
}

/// A shared space the member may add to: a new item put in it is the space's.
public struct NewItemSpace: Equatable, Sendable {

    public let id: String
    public let name: String

    public init(id: String, name: String) {
        self.id = id
        self.name = name
    }
}

/// The internet account calendars are synced from, with its name and primary address when the server gave them. The
/// calendars whose account the server did not name share one with an empty `id`.
public struct NewItemAccount: Equatable, Sendable {

    public let id: String
    public let name: String?
    public let address: String?

    public init(id: String, name: String? = nil, address: String? = nil) {
        self.id = id
        self.name = name
        self.address = address
    }
}

/// A calendar a new event can be put on; `account` is `nil` for an own calendar, and `space` is the space a calendar
/// of a space belongs to, `nil` for one of the person's own tenant.
public struct NewItemCalendar: Equatable, Sendable, Identifiable {

    public let id: String
    public let name: String
    public let color: String
    public let isDefault: Bool
    public let account: NewItemAccount?
    public let qualifier: NewItemCalendarQualifier
    public let space: NewItemSpace?

    public init(
        id: String,
        name: String,
        color: String,
        isDefault: Bool = false,
        account: NewItemAccount? = nil,
        qualifier: NewItemCalendarQualifier = .unqualified,
        space: NewItemSpace? = nil
    ) {
        self.id = id
        self.name = name
        self.color = color
        self.isDefault = isDefault
        self.account = account
        self.qualifier = qualifier
        self.space = space
    }
}

/// The calendars of one source: the own ones when `account` and `space` are both `nil`, else those of one internet
/// account or those of one space.
public struct NewItemCalendarGroup: Equatable, Sendable {

    public let account: NewItemAccount?
    public let calendars: [NewItemCalendar]

    public var space: NewItemSpace? {
        calendars.first?.space
    }

    public init(account: NewItemAccount? = nil, calendars: [NewItemCalendar]) {
        self.account = account
        self.calendars = calendars
    }
}

/// The new item sheet. `groups` are the calendars a new event can be put on, by where they come from: the own ones
/// first, then those of each internet account, then the calendar of each space without a shared project the member may
/// add to; no group is empty. `calendars` are the same calendars in one list, `spaces` the spaces a new task can be put
/// in, and `projects` those a new item can be put in, shared ones too, but none the member only reads.
public struct NewItemState: Equatable, Sendable {

    public var phase: NewItemPhase
    public var groups: [NewItemCalendarGroup]
    public var defaultDay: String
    public var projects: [ProjectRef]
    /// The user id of the person, whom a task of a shared project goes to without a choice.
    public var me: String?

    public var calendars: [NewItemCalendar] {
        groups.flatMap(\.calendars)
    }

    public var spaces: [NewItemSpace] {
        groups.compactMap(\.space)
    }

    public init(
        phase: NewItemPhase,
        groups: [NewItemCalendarGroup] = [],
        defaultDay: String,
        projects: [ProjectRef] = [],
        me: String? = nil
    ) {
        self.phase = phase
        self.groups = groups
        self.defaultDay = defaultDay
        self.projects = projects
        self.me = me
    }
}

/// The values of the new item form. The times are minutes of the day and are read only when `timed` (the end only
/// when `hasEnd`); an empty `calendarId` is the default calendar and an empty `endDay` an event that ends on `day`.
/// `url`, `alertMinutes` (before the start) and `travelMinutes` belong to an event, `flagged` to a task; `nil` is no
/// alert or no travel time. `projectId` is the project of the new item and decides its tenant: with one of a shared
/// tenant `calendarId` and `spaceId` are not read. Without a project an event is created in the tenant of its calendar,
/// and a task in the space `spaceId`, or in the person's own tasks when it is empty.
public struct NewItemDraft: Equatable, Sendable {

    public let kind: NewItemKind
    public let title: String
    public let day: String
    public let timed: Bool
    public let startMinutes: Int
    public let hasEnd: Bool
    public let endMinutes: Int
    public let place: String
    public let calendarId: String
    public let endDay: String
    public let notes: String
    public let url: String
    public let alertMinutes: Int?
    public let travelMinutes: Int?
    public let repeatRule: NewItemRepeat
    public let flagged: Bool
    /// The last day a repeating event occurs on, `YYYY-MM-DD`; empty for a series without an end.
    public let repeatEnd: String
    public let spaceId: String
    public let projectId: String
    /// Whom a new task of a shared project is for, by user id; `nil` leaves the choice to the server, and an event or
    /// a personal task never reads it.
    public let assignees: [String]?

    public init(
        kind: NewItemKind,
        title: String,
        day: String,
        timed: Bool,
        startMinutes: Int,
        hasEnd: Bool,
        endMinutes: Int,
        place: String,
        calendarId: String,
        endDay: String = "",
        notes: String = "",
        url: String = "",
        alertMinutes: Int? = nil,
        travelMinutes: Int? = nil,
        repeatRule: NewItemRepeat = .never,
        flagged: Bool = false,
        repeatEnd: String = "",
        spaceId: String = "",
        projectId: String = "",
        assignees: [String]? = nil
    ) {
        self.kind = kind
        self.title = title
        self.day = day
        self.timed = timed
        self.startMinutes = startMinutes
        self.hasEnd = hasEnd
        self.endMinutes = endMinutes
        self.place = place
        self.calendarId = calendarId
        self.endDay = endDay
        self.notes = notes
        self.url = url
        self.alertMinutes = alertMinutes
        self.travelMinutes = travelMinutes
        self.repeatRule = repeatRule
        self.flagged = flagged
        self.repeatEnd = repeatEnd
        self.spaceId = spaceId
        self.projectId = projectId
        self.assignees = assignees
    }
}

public enum NewItemAction: Equatable, Sendable {

    case create(NewItemDraft)
    /// The person changed a field: an earlier failure no longer applies.
    case edited
}

public enum NewItemEffect: Equatable, Sendable {

    /// The item exists, in the space `spaceId` or in the person's own tenant.
    case created(itemId: String, spaceId: String? = nil)
}

public typealias NewItemScreenModel = ScreenModel<NewItemState, NewItemAction, NewItemEffect>

/// New item form model for previews and tests; it never starts the Kotlin runtime.
public typealias ScriptedNewItemScreenModel = ScriptedScreenModel<NewItemState, NewItemAction, NewItemEffect>
