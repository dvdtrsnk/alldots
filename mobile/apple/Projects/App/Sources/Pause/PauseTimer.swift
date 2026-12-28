import Foundation

/// The countdown of one pause: when it started and how many seconds it lasts. Every answer is a function of the time
/// it is asked for, so a test reads it at the moments it chooses.
struct PauseTimer: Equatable, Sendable {

    // MARK: - Types
    enum Phase: Equatable, Sendable {
        /// The wait is running.
        case counting
        /// The wait is over and the app can be opened.
        case ready
    }

    /// The longest wait the server records for one pause.
    static let longestRecordedWait = 86_400

    // MARK: - Properties
    let startedAt: Date
    /// Seconds.
    let duration: Int

    // MARK: - Methods
    /// The seconds still to wait, rounded up so the last second shows 1 and the end shows 0.
    func remaining(at now: Date) -> Int {
        Int(max(0, Double(duration) - elapsed(at: now)).rounded(.up))
    }

    /// How much of the wait has passed, from 0 to 1.
    func progress(at now: Date) -> Double {
        guard duration > 0 else { return 1 }
        return min(1, elapsed(at: now) / Double(duration))
    }

    func phase(at now: Date) -> Phase {
        elapsed(at: now) >= Double(duration) ? .ready : .counting
    }

    /// The whole seconds that passed, which is what the pause records; a wait that outlasts the longest one the server
    /// takes is recorded as that one.
    func waited(at now: Date) -> Int {
        min(Int(elapsed(at: now)), Self.longestRecordedWait)
    }

    // MARK: - Private
    private func elapsed(at now: Date) -> TimeInterval {
        max(0, now.timeIntervalSince(startedAt))
    }
}
