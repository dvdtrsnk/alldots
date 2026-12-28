import CoreKit
import MacKit
import SwiftUI

/// A row of a form in a popover: a quiet label at the leading edge and its control beside it, on one line with the
/// controls of the other rows.
struct CalendarFormRow<Content: View>: View {

    // MARK: - Dependencies
    let label: LocalizedStringKey
    @ViewBuilder let content: Content

    /// The room of the labels.
    static var labelWidth: CGFloat { 84 }

    // MARK: - Body
    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text(label, bundle: .module)
                .foregroundStyle(.secondary)
                .lineLimit(1)
                .minimumScaleFactor(0.85)
                .frame(width: Self.labelWidth, alignment: .trailing)
            content
            Spacer(minLength: 0)
        }
        .frame(minHeight: 22)
    }
}

/// A day or a time in a field that is typed into. What is typed counts once the person pauses or leaves, so that
/// `1`, `15` on the way to `15:30` are not each written.
struct CalendarDateField: View {

    // MARK: - Dependencies
    let value: Date
    let components: DatePickerComponents
    var from: Date?
    let label: LocalizedStringKey
    let commit: @MainActor (Date) -> Void

    // MARK: - State
    @State private var typed: Date?
    /// What to do with the value now: the other field of the row may have been written since the typing began.
    @State private var latest = Latest()

    private final class Latest {

        var commit: @MainActor (Date) -> Void = { _ in }
    }

    // MARK: - Body
    var body: some View {
        latest.commit = commit
        return picker
            .datePickerStyle(.field)
            .labelsHidden()
            .fixedSize()
            .accessibilityLabel(Text(label, bundle: .module))
            .task(id: typed) {
                guard let typed, (try? await Task.sleep(for: .milliseconds(900))) != nil else { return }
                finish(typed)
            }
            .onDisappear { typed.map(finish) }
    }

    @ViewBuilder private var picker: some View {
        let selection = Binding(get: { typed ?? value }, set: { typed = $0 })
        if let from {
            DatePicker(selection: selection, in: from..., displayedComponents: components) { EmptyView() }
        } else {
            DatePicker(selection: selection, displayedComponents: components) { EmptyView() }
        }
    }

    private func finish(_ date: Date) {
        typed = nil
        if date != value { latest.commit(date) }
    }
}

/// Days and minutes as the dates a picker takes, in the zone of this Mac.
enum CalendarPickerDates {

    static func date(ofDay key: String) -> Date { IsoDay.date(from: key) ?? .now }

    /// A date with the local time `minutes` after midnight, on a January day that no zone shifts.
    static func time(_ minutes: Int) -> Date {
        let parts = DateComponents(
            year: 2001, month: 1, day: 1, hour: minutes / 60 % 24, minute: minutes % 60
        )
        return Calendar.current.date(from: parts) ?? .now
    }

    static func minutes(of date: Date) -> Int {
        let parts = Calendar.current.dateComponents([.hour, .minute], from: date)
        return (parts.hour ?? 0) * 60 + (parts.minute ?? 0)
    }

    /// `HH:mm` as the shared layer writes times.
    static func text(of date: Date) -> String {
        let minutes = minutes(of: date)
        return String(format: "%02d:%02d", minutes / 60, minutes % 60)
    }

    static func minutes(ofText text: String?) -> Int? {
        let parts = (text ?? "").split(separator: ":").compactMap { Int($0) }
        return parts.count == 2 ? parts[0] * 60 + parts[1] : nil
    }
}

/// The alerts and the travel times offered in the menus of an event, and their names.
@MainActor
enum CalendarDurations {

    static let timedAlerts = [0, 5, 10, 15, 30, 60, 120, 24 * 60, 48 * 60, 7 * 24 * 60]
    static let allDayAlerts = [0, 24 * 60, 48 * 60, 7 * 24 * 60]
    static let travels = [5, 15, 30, 60, 90, 120]

    static func alert(_ minutes: Int?, allDay: Bool) -> String {
        guard let minutes else { return String(localized: "newItem.none", bundle: .module) }
        guard minutes > 0 else {
            return allDay ? String(localized: "newItem.alert.onDay", bundle: .module)
                : String(localized: "newItem.alert.atTime", bundle: .module)
        }
        return CalendarItem.words("newItem.alert.before", CalendarFormats.duration(minutes))
    }

    static func travel(_ minutes: Int?) -> String {
        minutes.map(CalendarFormats.duration) ?? String(localized: "newItem.none", bundle: .module)
    }
}

/// A menu of lengths of time, with none first and the present one even when it is not among the usual ones.
struct CalendarDurationMenu: View {

    // MARK: - Dependencies
    /// What the length is of, for VoiceOver; the row around the menu shows it.
    let label: LocalizedStringKey
    let minutes: Int?
    let choices: [Int]
    let name: (Int?) -> String
    let choose: (Int?) -> Void

    // MARK: - Body
    var body: some View {
        Picker(selection: Binding(get: { minutes }, set: choose)) {
            Text(verbatim: name(nil)).tag(Int?.none)
            Divider()
            ForEach(shown, id: \.self) { Text(verbatim: name($0)).tag(Int?.some($0)) }
        } label: {
            Text(label, bundle: .module)
        }
        .pickerStyle(.menu)
        .labelsHidden()
        .buttonStyle(.borderless)
        .tint(.primary)
        .fixedSize()
    }

    private var shown: [Int] { Array(Set(choices + [minutes].compactMap { $0 })).sorted() }
}
