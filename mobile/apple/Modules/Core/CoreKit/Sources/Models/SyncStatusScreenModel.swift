import Foundation

/// What a change the server refused did.
public enum RefusedChangeKind: Equatable, Sendable {

    case created
    case changed
    case deleted
    case other
}

/// One property a refused change of a space did not write, since another member wrote it: what the property is called,
/// what the change set (`mine`) and what the other member has there (`theirs`). A text is empty for no value; both are
/// `nil` for values without words. Those of a note are the text a person reads, not its Markdown.
public struct RefusedValue: Equatable, Sendable {

    public let property: String
    public let mine: String?
    public let theirs: String?

    public init(property: String, mine: String?, theirs: String?) {
        self.property = property
        self.mine = mine
        self.theirs = theirs
    }
}

/// A change the server refused: `id` names it for a retry or a discard, `title` is what its item is called when the
/// device knew it, `kind` what it did and `reason` why the server refused it. `inboxItem` is set for a change of a
/// captured Inbox item that was refused because its card is in a space, and `values` are what a change of a space did
/// not write over another member's. `text` is what the person wrote and no server holds, as a person reads it, and
/// `canRetry` whether the change can be sent once more.
public struct RefusedChange: Equatable, Sendable, Identifiable {

    public let id: String
    public let title: String?
    public let kind: RefusedChangeKind
    public let reason: FailureKind
    public let inboxItem: InboxItemRefusal?
    public let values: [RefusedValue]
    public let text: String?
    public let canRetry: Bool

    public init(
        id: String,
        title: String?,
        kind: RefusedChangeKind,
        reason: FailureKind,
        inboxItem: InboxItemRefusal? = nil,
        values: [RefusedValue] = [],
        text: String? = nil,
        canRetry: Bool = true
    ) {
        self.id = id
        self.title = title
        self.kind = kind
        self.reason = reason
        self.inboxItem = inboxItem
        self.values = values
        self.text = text
        self.canRetry = canRetry
    }
}

/// What a signed-in scene tells of the changes it has not brought to the server: whether it is offline, how many
/// changes wait to be sent, and the changes the server refused since they were dismissed (`failed` of them), oldest
/// first. `lostOnSignOut` is how many changes a sign-out would delete, for the question before it: those in the queue
/// and the pages with a text the server does not hold, not the captures of the Inbox. Until `isKnown`, what the device
/// keeps of them has not been read and the rest says nothing.
public struct SyncStatusState: Equatable, Sendable {

    public let offline: Bool
    public let waiting: Int
    public let failed: Int
    public let refused: [RefusedChange]
    public let isKnown: Bool
    public let lostOnSignOut: Int

    public init(
        offline: Bool,
        waiting: Int,
        failed: Int,
        refused: [RefusedChange] = [],
        isKnown: Bool = true,
        lostOnSignOut: Int = 0
    ) {
        self.offline = offline
        self.waiting = waiting
        self.failed = failed
        self.refused = refused
        self.isKnown = isKnown
        self.lostOnSignOut = lostOnSignOut
    }
}

public enum SyncStatusAction: Equatable, Sendable {

    /// The person saw the refused changes; they are forgotten until another one is refused.
    case dismissFailures
    /// Sends the refused change with this id once more.
    case retry(String)
    /// Forgets the refused change with this id.
    case discard(String)
}

/// The sync status screen model raises no effects.
public typealias SyncStatusScreenModel = ScreenModel<SyncStatusState, SyncStatusAction, Never>

/// Sync status screen model for previews and tests; it never starts the Kotlin runtime.
public typealias ScriptedSyncStatusScreenModel = ScriptedScreenModel<SyncStatusState, SyncStatusAction, Never>
