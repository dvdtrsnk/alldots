import Foundation

/// The last positions of a finger or the pointer with their times, for the speed it lets go at.
struct JournalSpeedSamples {

    private var points: [(position: CGFloat, time: TimeInterval)] = []

    mutating func add(_ position: CGFloat, at time: TimeInterval) {
        points.append((position, time))
        points.removeAll { time - $0.time > Self.window }
    }

    /// Points a second over the last tenth of a second before `time`; 0 when it stood still before that.
    func speed(at time: TimeInterval) -> CGFloat {
        let recent = points.filter { time - $0.time <= Self.window }
        guard let first = recent.first, let last = recent.last, last.time > first.time else { return 0 }
        return (last.position - first.position) / CGFloat(last.time - first.time)
    }

    private static let window: TimeInterval = 0.1
}
