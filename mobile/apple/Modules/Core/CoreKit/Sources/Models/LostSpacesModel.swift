import Foundation

/// An item the device learned to be in another tenant: `nil` is the person's own, else the id of a space. With
/// `everything` the whole shared project came back to the person: `itemId` is its root project, and every screen that
/// shows anything of `from` belongs to `to`.
public struct MovedItem: Equatable, Sendable {
    public let itemId: String
    public let from: String?
    public let to: String?
    public let everything: Bool

    public init(itemId: String, from: String?, to: String?, everything: Bool) {
        self.itemId = itemId
        self.from = from
        self.to = to
        self.everything = everything
    }
}

/// The spaces the person lost, and the items that moved. A space is lost when the person leaves it, is removed from it
/// or it is deleted; the app closes the screens that show it.
@MainActor
public protocol LostSpacesModel: AnyObject, Sendable {

    /// The id of each space whose project is gone, not of one whose project came back to the person. Every call returns a new stream;
    /// cancelling its task ends it.
    func ids() -> AsyncStream<String>

    /// The name of the project of a space of `ids()`, which the device has forgotten otherwise; `nil` when the list of
    /// the projects never named one.
    func projectName(of spaceId: String) -> String?

    /// Each item the device learns to be in another tenant. Every call returns a new stream; cancelling its task ends
    /// it.
    func moved() -> AsyncStream<MovedItem>
}

/// Lost spaces for previews and native tests; it never starts the Kotlin runtime.
@MainActor
public final class ScriptedLostSpaces: LostSpacesModel {

    // MARK: - Properties
    private var continuations: [AsyncStream<String>.Continuation] = []
    private var movedContinuations: [AsyncStream<MovedItem>.Continuation] = []

    /// What `projectName(of:)` answers, by the id of the space.
    public var projectNames: [String: String] = [:]

    // MARK: - Init
    public init() {}

    // MARK: - LostSpacesModel
    public func ids() -> AsyncStream<String> {
        let (stream, continuation) = AsyncStream.makeStream(of: String.self)
        continuations.append(continuation)
        return stream
    }

    public func projectName(of spaceId: String) -> String? {
        projectNames[spaceId]
    }

    public func moved() -> AsyncStream<MovedItem> {
        let (stream, continuation) = AsyncStream.makeStream(of: MovedItem.self)
        movedContinuations.append(continuation)
        return stream
    }

    // MARK: - Test controls
    /// Tells every observer that the space `id` is lost.
    public func send(_ id: String) {
        continuations.forEach { $0.yield(id) }
    }

    /// Tells every observer that `item` moved.
    public func send(_ item: MovedItem) {
        movedContinuations.forEach { $0.yield(item) }
    }

    /// Ends every stream handed out so far.
    public func finish() {
        continuations.forEach { $0.finish() }
        continuations = []
        movedContinuations.forEach { $0.finish() }
        movedContinuations = []
    }
}
