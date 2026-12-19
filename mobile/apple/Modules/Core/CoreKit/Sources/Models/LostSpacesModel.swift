import Foundation

/// The spaces the person lost. A space is lost when the person leaves it, is removed from it or it is deleted; the app
/// closes the screens that show it.
@MainActor
public protocol LostSpacesModel: AnyObject, Sendable {

    /// The id of each lost space, once. Every call returns a new stream; cancelling its task ends it.
    func ids() -> AsyncStream<String>
}

/// Lost spaces for previews and native tests; it never starts the Kotlin runtime.
@MainActor
public final class ScriptedLostSpaces: LostSpacesModel {

    // MARK: - Properties
    private var continuations: [AsyncStream<String>.Continuation] = []

    // MARK: - Init
    public init() {}

    // MARK: - LostSpacesModel
    public func ids() -> AsyncStream<String> {
        let (stream, continuation) = AsyncStream.makeStream(of: String.self)
        continuations.append(continuation)
        return stream
    }

    // MARK: - Test controls
    /// Tells every observer that the space `id` is lost.
    public func send(_ id: String) {
        continuations.forEach { $0.yield(id) }
    }

    /// Ends every stream handed out so far.
    public func finish() {
        continuations.forEach { $0.finish() }
        continuations = []
    }
}
