/// Whether a chat says that a file could not be read. Reads may overlap and end in any order: only a read started
/// after the last failure, with every file readable, takes the bar away.
public struct UnreadableFileBar: Equatable, Sendable {

    public enum Event: Equatable, Sendable {

        case readStarted
        /// The read that started as the `read`th of the chat ended.
        case readEnded(read: Int, failed: Bool)
        /// The person closed the bar.
        case closed
    }

    public private(set) var isShown = false
    /// How many reads the chat has started.
    public private(set) var started = 0
    /// How many had started when the last failure arrived.
    private var startedAtFailure = 0

    public init() {}

    public mutating func apply(_ event: Event) {
        switch event {
        case .readStarted:
            started += 1
        case .readEnded(_, failed: true):
            startedAtFailure = started
            isShown = true
        case .readEnded(let read, failed: false):
            if read > startedAtFailure { isShown = false }
        case .closed:
            isShown = false
        }
    }
}
