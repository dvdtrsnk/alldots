import Foundation

public enum SempReviewPhase: Equatable, Sendable {

    /// No page shows the changes of a reply.
    case hidden
    case loading
    case ready
    case failure(FailureKind?)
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

/// The bar over a page that shows what a reply changed in it.
public struct SempReviewState: Equatable, Sendable {

    public var phase: SempReviewPhase
    /// The marked item, so a host shows the bar only over its page.
    public var itemId: String?
    public var title: String?
    public var databaseKey: String?
    public var fields: [SempReviewField]
    public var canRevert: Bool
    public var isReverting: Bool
    public var isReverted: Bool
    /// How many items a revert left as they are.
    public var conflicts: Int
    public var revertFailed: Bool

    public init(
        phase: SempReviewPhase = .hidden,
        itemId: String? = nil,
        title: String? = nil,
        databaseKey: String? = nil,
        fields: [SempReviewField] = [],
        canRevert: Bool = false,
        isReverting: Bool = false,
        isReverted: Bool = false,
        conflicts: Int = 0,
        revertFailed: Bool = false
    ) {
        self.phase = phase
        self.itemId = itemId
        self.title = title
        self.databaseKey = databaseKey
        self.fields = fields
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
    /// Takes the marks off the page.
    case done
    /// The page of an item is no longer shown, which ends the marks if they are its.
    case left(itemId: String)
}

public typealias SempReviewScreenModel = ScreenModel<SempReviewState, SempReviewAction, Never>

/// Review screen model for previews and tests; it never starts the Kotlin runtime.
public typealias ScriptedSempReviewScreenModel = ScriptedScreenModel<SempReviewState, SempReviewAction, Never>
