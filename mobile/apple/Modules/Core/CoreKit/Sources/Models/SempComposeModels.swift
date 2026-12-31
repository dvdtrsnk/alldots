import Foundation

/// Why a file is not attached: it is too large, the message has no room for it, or its upload failed.
public enum SempFileProblem: Equatable, Sendable {

    case tooLarge
    case tooMany
    case upload
}

public enum SempFilePhase: Equatable, Sendable {

    case uploading
    case ready
    case failed(SempFileProblem)
}

/// A file the person adds to the next message.
public struct SempFile: Equatable, Identifiable, Sendable {

    public let id: String
    public let name: String
    public let mimeType: String
    public let phase: SempFilePhase

    public init(id: String, name: String, mimeType: String, phase: SempFilePhase) {
        self.id = id
        self.name = name
        self.mimeType = mimeType
        self.phase = phase
    }
}

/// A mention in a text being written: `length` UTF-16 units from `start` show as `@title` and stand for the item.
public struct SempDraftMention: Equatable, Hashable, Sendable {

    public var start: Int
    public var length: Int
    public let itemId: String
    public let databaseId: String
    public let title: String

    public init(start: Int, length: Int, itemId: String, databaseId: String, title: String) {
        self.start = start
        self.length = length
        self.itemId = itemId
        self.databaseId = databaseId
        self.title = title
    }
}

/// An object the person can mention.
public struct SempMentionSuggestion: Equatable, Identifiable, Sendable {

    public var id: String { itemId }
    public let itemId: String
    public let databaseId: String
    public let databaseKey: String?
    public let kind: SempTargetKind
    public let title: String
    public let projectTitle: String?

    public init(
        itemId: String,
        databaseId: String,
        databaseKey: String?,
        kind: SempTargetKind,
        title: String,
        projectTitle: String? = nil
    ) {
        self.itemId = itemId
        self.databaseId = databaseId
        self.databaseKey = databaseKey
        self.kind = kind
        self.title = title
        self.projectTitle = projectTitle
    }
}

/// The list of objects under the `@` being typed: the text from `start` to the cursor is replaced by the chosen
/// mention. While `isLoading`, `suggestions` are those of the text typed before.
public struct SempMentionState: Equatable, Sendable {

    public let start: Int
    public let query: String
    public let isLoading: Bool
    public let suggestions: [SempMentionSuggestion]
    /// The search did not answer, which is no statement about what matches.
    public let isFailed: Bool

    public init(
        start: Int,
        query: String,
        isLoading: Bool,
        suggestions: [SempMentionSuggestion],
        isFailed: Bool = false
    ) {
        self.start = start
        self.query = query
        self.isLoading = isLoading
        self.suggestions = suggestions
        self.isFailed = isFailed
    }
}

/// A mention in a sent message, where its `@title` is in the entry's text, in UTF-16 units.
public struct SempEntryMention: Equatable, Sendable {

    public let start: Int
    public let length: Int
    public let itemId: String
    public let databaseKey: String?

    public init(start: Int, length: Int, itemId: String, databaseKey: String?) {
        self.start = start
        self.length = length
        self.itemId = itemId
        self.databaseKey = databaseKey
    }
}

public enum SempUndoPhase: Equatable, Sendable {

    case available
    case undoing
    case undone
}

/// Taking back what a reply changed. `conflicts` counts the items left as they are.
public struct SempUndo: Equatable, Sendable {

    public let phase: SempUndoPhase
    public let conflicts: Int

    public init(phase: SempUndoPhase, conflicts: Int = 0) {
        self.phase = phase
        self.conflicts = conflicts
    }
}
