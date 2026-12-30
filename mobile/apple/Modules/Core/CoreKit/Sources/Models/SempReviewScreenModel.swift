import Foundation

public enum SempReviewBlockMark: Equatable, Sendable {

    case same
    case added
    case changed
    case removed
}

/// A block of the page as it is drawn under review.
public struct SempReviewBlock: Equatable, Identifiable, Sendable {

    public var id: String { block.id }
    public let mark: SempReviewBlockMark
    public let block: NoteEditorBlock

    public init(mark: SempReviewBlockMark, block: NoteEditorBlock) {
        self.mark = mark
        self.block = block
    }
}

/// A property the reply changed, in the server's words; nil where it had or has no value.
public struct SempReviewField: Equatable, Identifiable, Sendable {

    public var id: String { key }
    public let key: String
    public let label: String
    public let before: String?
    public let after: String?

    public init(key: String, label: String, before: String?, after: String?) {
        self.key = key
        self.label = label
        self.before = before
        self.after = after
    }
}

/// What one reply did to one item, drawn as its page.
public struct SempReviewState: Equatable, Sendable {

    public var phase: SempPhase
    public var title: String?
    public var databaseKey: String?
    public var kind: SempTargetKind
    public var change: SempChangeType?
    public var fields: [SempReviewField]
    public var blocks: [SempReviewBlock]
    public var canRevert: Bool
    public var isReverting: Bool
    public var isReverted: Bool
    /// How many items a revert left as they are.
    public var conflicts: Int
    public var revertFailed: Bool

    public init(
        phase: SempPhase,
        title: String? = nil,
        databaseKey: String? = nil,
        kind: SempTargetKind = .other,
        change: SempChangeType? = nil,
        fields: [SempReviewField] = [],
        blocks: [SempReviewBlock] = [],
        canRevert: Bool = false,
        isReverting: Bool = false,
        isReverted: Bool = false,
        conflicts: Int = 0,
        revertFailed: Bool = false
    ) {
        self.phase = phase
        self.title = title
        self.databaseKey = databaseKey
        self.kind = kind
        self.change = change
        self.fields = fields
        self.blocks = blocks
        self.canRevert = canRevert
        self.isReverting = isReverting
        self.isReverted = isReverted
        self.conflicts = conflicts
        self.revertFailed = revertFailed
    }
}

public enum SempReviewAction: Equatable, Sendable {

    case retry
    case revert
    /// Ends the review and goes to the item itself.
    case done
}

public enum SempReviewEffect: Equatable, Sendable {

    /// Leave the review, and open the item when it `itemExists`.
    case close(itemId: String, databaseKey: String?, spaceId: String?, itemExists: Bool)
}

public typealias SempReviewScreenModel = ScreenModel<SempReviewState, SempReviewAction, SempReviewEffect>

/// Review screen model for previews and tests; it never starts the Kotlin runtime.
public typealias ScriptedSempReviewScreenModel =
    ScriptedScreenModel<SempReviewState, SempReviewAction, SempReviewEffect>
