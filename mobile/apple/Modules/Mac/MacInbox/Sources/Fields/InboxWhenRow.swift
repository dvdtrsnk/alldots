import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// A day, or a day and a time, each a value that opens its picker. A part the card has no value for yet starts with
/// today, or with the morning. No time is shown when the card says that the item takes the whole day.
struct InboxWhenRow: View {

    // MARK: - Dependencies
    let field: InboxField
    let onDate: (String) -> Void
    let onTime: (String) -> Void

    // MARK: - State
    @State private var isPickingDay = false
    @State private var isPickingTime = false

    /// Where a time the card has none of begins.
    private static let morning = "09:00"

    // MARK: - Body
    var body: some View {
        InboxFieldRow(field: field) {
            HStack(spacing: 10) {
                day
                if field.type == .datetime, field.showTime { time }
            }
        }
    }
}

// MARK: - Subviews
private extension InboxWhenRow {

    var day: some View {
        Button { isPickingDay = true } label: {
            value(InboxFormatting.day(field.date), placeholder: "inbox.pick", isActive: isPickingDay)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text(verbatim: field.title))
        .accessibilityValue(Text(verbatim: InboxFormatting.day(field.date) ?? inboxText("inbox.pick")))
        .accessibilityIdentifier(field.identifier + ".date")
        .macPopover(isPresented: $isPickingDay, width: 238) {
            InboxDayPicker(day: field.date) { day in
                isPickingDay = false
                if let day, day != field.date { onDate(day) }
            }
        }
    }

    var time: some View {
        Button { isPickingTime = true } label: {
            value(InboxFormatting.time(field.time), placeholder: "inbox.pickTime", isActive: isPickingTime)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text(verbatim: field.title))
        .accessibilityValue(Text(verbatim: InboxFormatting.time(field.time) ?? inboxText("inbox.pickTime")))
        .accessibilityIdentifier(field.identifier + ".time")
        .macPopover(isPresented: $isPickingTime, width: 190) {
            InboxTimeForm(time: field.time ?? Self.morning) { time in
                isPickingTime = false
                if time != field.time { onTime(time) }
            }
        }
    }

    func value(_ text: String?, placeholder: LocalizedStringKey, isActive: Bool) -> some View {
        Group {
            if let text {
                Text(verbatim: text).monospacedDigit()
            } else {
                Text(placeholder, bundle: .module)
                    .foregroundStyle(field.missing ? Theme.Colors.destructive : Color.secondary.opacity(0.7))
            }
        }
        .font(.system(size: 13.5))
        .inboxValue(isActive: isActive)
    }
}

/// A time in a popover; Return saves it.
struct InboxTimeForm: View {

    // MARK: - Dependencies
    let onSave: (String) -> Void
    @State private var time: Date
    @FocusState private var isFocused: Bool

    // MARK: - Init
    init(time: String, onSave: @escaping (String) -> Void) {
        self.onSave = onSave
        _time = State(initialValue: ClockTime.date(from: time) ?? .now)
    }

    // MARK: - Body
    var body: some View {
        HStack {
            DatePicker(selection: $time, displayedComponents: .hourAndMinute) {
                Text("inbox.pickTime", bundle: .module)
            }
            .labelsHidden()
            .datePickerStyle(.stepperField)
            .focused($isFocused)
            .macInitialFocus($isFocused)
            .accessibilityIdentifier(MacInboxIdentifiers.picker + ".time")
            Spacer()
            Button { onSave(ClockTime.string(from: time)) } label: { Text("inbox.save", bundle: .module) }
                .buttonStyle(.macPrimary)
                .keyboardShortcut(.defaultAction)
                .accessibilityIdentifier(MacInboxIdentifiers.picker + ".time.save")
        }
        .padding(MacMetrics.Spacing.medium)
    }
}
