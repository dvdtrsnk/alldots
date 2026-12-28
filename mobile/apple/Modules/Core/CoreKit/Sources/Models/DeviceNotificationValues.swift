import Foundation

/// The APNs environment a device token belongs to: the sandbox for a development build, production for a distributed
/// one. The raw value is what the app's Info.plist names under `AlldotsApnsEnvironment`.
public enum PushEnvironment: String, Equatable, Sendable {

    case sandbox
    case production
}

public enum DeviceReminderKind: Equatable, Sendable {

    case event
    case task
    /// A reminder of the coming bedtime of the sleep plan; it names no item and leads nowhere.
    case bedtime
}

/// A reminder the device shows itself. `identifier` names its local notification and is the same for the same reminder
/// at the same moment on every read; `itemId` and `title` are empty for a bedtime reminder, whose `startsAt` is the
/// bedtime. `spaceId` is the shared space of an event or task that is one of a space, `nil` for a personal one.
public struct DeviceReminder: Equatable, Sendable {

    public let identifier: String
    public let kind: DeviceReminderKind
    public let itemId: String
    public let title: String
    public let fireAt: Date
    public let startsAt: Date
    public let spaceId: String?

    public init(
        identifier: String,
        kind: DeviceReminderKind,
        itemId: String,
        title: String,
        fireAt: Date,
        startsAt: Date,
        spaceId: String? = nil
    ) {
        self.identifier = identifier
        self.kind = kind
        self.itemId = itemId
        self.title = title
        self.fireAt = fireAt
        self.startsAt = startsAt
        self.spaceId = spaceId
    }
}

/// What a silent push asks the device to read again.
public enum DeviceResync: Equatable, Sendable {

    case reminders
    case sleepAlarms
}

/// How far one run of the sleep alarms got, as the shared layer reports it.
public enum SleepAlarmSyncResult: Equatable, Sendable {

    /// The device holds the alarms the sleep plan asks for.
    case synced
    /// The device has no alarms to ring; nothing was done.
    case unsupported
    /// The sleep plan could not be read, so the alarms the device holds stay.
    case readFailed
    /// The person has not allowed the app to ring alarms.
    case notAuthorized
    /// The device holds as many alarms as it lets the app hold.
    case limitReached
    /// The device could not list, remove or ring an alarm for a reason the app cannot explain.
    case deviceFailed
}

/// How one run of the task alarms ended: `result` as for the sleep alarms, and `ringing`, the identifiers of the
/// reminders (`DeviceReminder.identifier`) whose alarm the device holds, so their notification is not shown beside it.
public struct TaskAlarmOutcome: Equatable, Sendable {

    public let result: SleepAlarmSyncResult
    public let ringing: Set<String>

    public init(result: SleepAlarmSyncResult, ringing: Set<String>) {
        self.result = result
        self.ringing = ringing
    }
}

/// Where a tapped notification leads.
public enum NotificationTarget: Equatable, Sendable {

    /// A personal event; with a `spaceId`, the event of that space a reminder of the space names.
    case event(id: String, spaceId: String? = nil)
    /// A personal task; with a `spaceId`, the task of that space a notification of the space names.
    case task(id: String, spaceId: String? = nil)
    case invitations
    /// The spaces page of the profile: an invitation to a space or another change of one.
    case spaces
    /// The invitations to projects that wait for an answer.
    case projectInvitations
    /// A shared project; `spaceId` is where its content lives.
    case project(id: String, spaceId: String)
    /// The list of projects.
    case projects
    /// An item a move that failed left where it was, with a `spaceId` in that space.
    case item(id: String, databaseKey: String, spaceId: String? = nil)
    /// A request of Semp that waits for approval: a personal one, or with a `spaceId` one of that space.
    case approval(id: String, spaceId: String? = nil)
}
