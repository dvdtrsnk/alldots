import Foundation

/// An area that keeps something the person began in windows of its own, which the shell does not know: the editors of
/// messages.
@MainActor
public protocol MacWorkKeeping: AnyObject {

    /// Whether something would be lost if the app ended now.
    var hasWork: Bool { get }
    /// Saves it before the app or the session ends; false when the person decided to stay.
    func finish() async -> Bool
    /// The session is over: what is of the person leaves the screen, and nothing of it may come back.
    func sessionEnded()
}

/// The work of every area that is open outside the pages. The app asks it before it quits or signs the person out,
/// and tells it when the session ended.
@MainActor
public final class MacOpenWork {

    // MARK: - Properties
    public static let shared = MacOpenWork()
    private var keepers: [any MacWorkKeeping] = []

    // MARK: - Init
    public init() {}

    // MARK: - Methods
    public func register(_ keeper: any MacWorkKeeping) {
        if !keepers.contains(where: { $0 === keeper }) { keepers.append(keeper) }
    }

    public var hasWork: Bool { keepers.contains(where: \.hasWork) }

    /// Lets each area save its work; false as soon as the person decided to stay.
    public func finish() async -> Bool {
        for keeper in keepers where keeper.hasWork {
            guard await keeper.finish() else { return false }
        }
        return true
    }

    /// Runs `end`, which quits or signs the person out, once the work is saved; not when the person decided to stay.
    @discardableResult
    public func finish(then end: @escaping @MainActor () -> Void) -> Task<Void, Never> {
        Task { if await finish() { end() } }
    }

    public func sessionEnded() { keepers.forEach { $0.sessionEnded() } }
}
