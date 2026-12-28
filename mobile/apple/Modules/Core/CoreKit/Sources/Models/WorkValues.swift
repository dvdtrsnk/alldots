import Foundation

// The vocabulary of tasks and events that the Tasks screen and the Podrobnosti sheet share.

/// What a Podrobnosti sheet shows: a task, or an event of the calendar.
public enum ItemKind: Equatable, Hashable, Codable, Sendable {

    case task
    case event
}

/// How a task reminds of itself at its time: not at all, by a notification, or by a system alarm that rings through
/// silent mode and a Focus.
public enum TaskReminder: Equatable, Hashable, Sendable, CaseIterable {

    case off
    case notification
    case alarm
}

/// A member's own answer to an event of a shared space: nobody else sees or changes it.
public enum EventResponse: Equatable, Hashable, Sendable, CaseIterable {

    case accepted
    case tentative
    case declined
}

/// How a task repeats: one of the server's presets, or `custom`, a rule the person composed (see `RepeatRule`).
public enum TaskRepeat: Equatable, Hashable, Sendable, CaseIterable {

    case never
    case daily
    case weekdays
    case weekly
    case monthly
    case yearly
    case custom
}

/// How a value of an item is tied to its source: followed, followed once and since changed, or always computed.
public enum LinkState: Equatable, Sendable {

    case inherited
    case broken
    case derived
}

/// The values of an item that can follow another item.
public enum LinkedValue: Equatable, Sendable {

    case project
    case people
}

/// A thing an item points at: a person, a file, an event, a company. `color` is a `#RRGGBB` string when it has one.
public struct EntityRef: Equatable, Hashable, Sendable, Identifiable {

    public let id: String
    public let title: String
    public let color: String?

    public init(id: String, title: String, color: String? = nil) {
        self.id = id
        self.title = title
        self.color = color
    }
}

/// A project a task or an event can be tied to. `parentId` is the project it is nested under, nil for a top-level
/// project; `ancestors` are the names above it, the top-level project's first and its parent's last, empty for a
/// top-level project, so that a list can tell two projects of one name apart ("Parent > Child").
public struct ProjectRef: Equatable, Hashable, Sendable, Identifiable {

    public let id: String
    public let title: String
    public let color: String?
    public let parentId: String?
    public let ancestors: [String]
    /// The shared space the project lives in, nil for the person's own.
    public let spaceId: String?
    /// The root of a shared project, which carries the mark; its subprojects do not.
    public let isShared: Bool
    /// The person can only read what the project holds.
    public let readOnly: Bool
    /// The colour the calendar draws the events of a shared project in; nil for a personal one.
    public let eventColor: String?

    public init(
        id: String,
        title: String,
        color: String? = nil,
        parentId: String? = nil,
        ancestors: [String] = [],
        spaceId: String? = nil,
        isShared: Bool = false,
        readOnly: Bool = false,
        eventColor: String? = nil
    ) {
        self.id = id
        self.title = title
        self.color = color
        self.parentId = parentId
        self.ancestors = ancestors
        self.spaceId = spaceId
        self.isShared = isShared
        self.readOnly = readOnly
        self.eventColor = eventColor
    }

    /// The names from the top-level project down to this one, itself last.
    public var path: [String] { ancestors + [title] }
}

/// A project's path of names, the way every place that shows projects words it: "Parent > Child". Searching by path
/// is the shared layer's: `matches(_:search:)` asks it.
public enum ProjectPath {

    /// What tells the names above a project from its own.
    public static let separator = " > "

    /// The names joined for display.
    public static func text(_ path: [String]) -> String {
        path.joined(separator: separator)
    }
}

/// Where a followed value comes from and, once broken, whether Semp broke it.
public struct ValueLink: Equatable, Sendable {

    public let state: LinkState
    public let sourceTitle: String?
    public let brokenBySemp: Bool

    public init(state: LinkState, sourceTitle: String? = nil, brokenBySemp: Bool = false) {
        self.state = state
        self.sourceTitle = sourceTitle
        self.brokenBySemp = brokenBySemp
    }
}
