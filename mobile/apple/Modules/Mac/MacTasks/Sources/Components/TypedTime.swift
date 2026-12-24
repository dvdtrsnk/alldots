import CoreKit
import Foundation

// MARK: - Steps
extension TypedTime {

    /// `time` moved by `minutes` to the next quarter in that direction; `time` itself when that is another day.
    static func stepped(_ time: String, by minutes: Int) -> String {
        let numbers = time.split(separator: ":").compactMap { Int($0) }
        guard numbers.count == 2, minutes != 0 else { return time }
        let now = numbers[0] * 60 + numbers[1]
        let step = abs(minutes)
        let next = minutes > 0 ? (now / step + 1) * step : ((now + step - 1) / step - 1) * step
        guard (0..<24 * 60).contains(next) else { return time }
        return String(format: "%02d:%02d", next / 60, next % 60)
    }
}
