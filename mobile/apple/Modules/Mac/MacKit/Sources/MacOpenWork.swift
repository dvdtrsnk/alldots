import Foundation

/// An area that keeps something the person began in windows of its own, which the shell does not know: the editors of
/// messages, a recording.
@MainActor
public protocol MacWorkKeeping: AnyObject {

    /// Whether something would be lost if the app ended now.
    var hasWork: Bool { get }
    /// Saves it before the app ends or the person signs out; false when the person decided to stay.
    func finish() async -> Bool
    /// The person signed out: what is theirs leaves the screen.
    func sessionEnded()
}

/// The work of every area that is open outside the pages. It is asked before the app quits and before the person
/// signs out, and told when the session ends, also when nobody was asked.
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

    public func sessionEnded() { keepers.forEach { $0.sessionEnded() } }
}
