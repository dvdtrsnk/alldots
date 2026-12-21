import CoreKit
import MacKit
import SwiftUI

/// A time of day to type: `9`, `930`, `9.30` and `9:30` all work. The arrows move it by a quarter of an hour, and the
/// menu beside it offers the usual times of the day. What is no time goes back to what the field showed.
struct TimeField: View {

    // MARK: - Dependencies
    /// `HH:mm`; nil shows the placeholder.
    let time: String?
    var placeholder = "–:––"
    let identifier: String
    let set: (String) -> Void

    // MARK: - State
    @State private var typed: String?
    @State private var isFocused = false

    // MARK: - Body
    var body: some View {
        WritingField(
            text: Binding(get: { typed ?? shown }, set: { typed = $0 }),
            placeholder: placeholder,
            style: .init(hasDigitsOfOneWidth: true, hugsText: true),
            isFocused: $isFocused,
            keys: .init(onReturn: commit, onEscape: cancel, onArrow: step),
            selectsAll: true,
            identifier: identifier
        )
        .padding(.horizontal, 7)
        .frame(minWidth: 50, minHeight: 24)
        .background(
            Color.primary.opacity(isFocused ? 0 : MacMetrics.Fill.hover),
            in: .rect(cornerRadius: MacMetrics.Radius.small)
        )
        .overlay {
            RoundedRectangle(cornerRadius: MacMetrics.Radius.small)
                .strokeBorder(Color.accentColor, lineWidth: isFocused ? 1.5 : 0)
        }
        .contentShape(.rect)
        .onTapGesture { isFocused = true }
        .contextMenu {
            ForEach(TaskTimeChoice.allCases, id: \.time) { choice in Button(choice.title) { set(choice.time) } }
        }
        .onChange(of: isFocused) { _, focused in if !focused { apply() } }
    }
}

// MARK: - Actions
private extension TimeField {

    var shown: String { time.map(WorkFormatting.clock) ?? "" }

    func commit() {
        apply()
        isFocused = false
    }

    func cancel() {
        typed = nil
        isFocused = false
    }

    func apply() {
        guard let text = typed else { return }
        typed = nil
        if let new = TypedTime.parse(text), new != time { set(new) }
    }

    func step(_ direction: Int) -> Bool {
        let base = typed.flatMap(TypedTime.parse) ?? time ?? "09:00"
        typed = nil
        set(TypedTime.stepped(base, by: -direction * 15))
        return true
    }
}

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

    /// `time` moved by `minutes` to the next quarter in that direction, within the day.
    static func stepped(_ time: String, by minutes: Int) -> String {
        let numbers = time.split(separator: ":").compactMap { Int($0) }
        guard numbers.count == 2, minutes != 0 else { return time }
        let now = numbers[0] * 60 + numbers[1]
        let step = abs(minutes)
        let next = minutes > 0 ? (now / step + 1) * step : ((now + step - 1) / step - 1) * step
        let day = min(max(next, 0), 24 * 60 - step)
        return String(format: "%02d:%02d", day / 60, day % 60)
    }
}
