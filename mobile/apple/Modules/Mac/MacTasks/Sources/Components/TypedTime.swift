import Foundation

/// Reads a time of day the way people type one.
enum TypedTime {

    /// `HH:mm` of `text`, or nil when it names no time of day. One or two digits are hours; three or four are hours and
    /// minutes. Hours and minutes may be parted by `:`, `.`, `,`, `h` or a space.
    static func parse(_ text: String) -> String? {
        let parts = text.lowercased()
            .split { ":.,h ".contains($0) }
            .map(String.init)
        guard (1...2).contains(parts.count), parts.allSatisfy({ $0.allSatisfy(\.isNumber) }) else { return nil }
        let hours: Int?
        let minutes: Int?
        if parts.count == 2 {
            hours = Int(parts[0])
            // `9:3` is half past nine being typed, not three minutes past.
            minutes = Int(parts[1].count == 1 ? parts[1] + "0" : parts[1])
        } else if parts[0].count > 2 {
            hours = Int(parts[0].dropLast(2))
            minutes = Int(parts[0].suffix(2))
        } else {
            hours = Int(parts[0])
            minutes = 0
        }
        guard let hours, let minutes, (0..<24).contains(hours), (0..<60).contains(minutes) else { return nil }
        return String(format: "%02d:%02d", hours, minutes)
    }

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
