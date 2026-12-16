import CoreKit
import DesignSystem
import SwiftUI

/// The time button of a task's card, there once the task has a day: a glass circle that becomes a chip with the start
/// time once one is set. Its menu offers no time, five times of the day and a time of the person's own pick on wheels.
struct TaskTimeButton: View {

    // MARK: - Dependencies
    @Binding var draft: TaskDraft
    /// Runs after a time was picked, so the card gets the keyboard back.
    let picked: () -> Void

    // MARK: - State
    @State private var customOpen = false

    // MARK: - Body
    var body: some View {
        Menu {
            Picker(selection: time) {
                Label { Text("tasks.editor.time.none", bundle: .module) } icon: { Image(systemName: "clock") }
                    .tag(String?.none)
                ForEach(TaskTimeChoice.allCases, id: \.time) { choice in
                    Text(choice.title).tag(String?.some(choice.time))
                }
                if let custom {
                    Text(WorkFormatting.clock(custom)).tag(String?.some(custom))
                }
            } label: {
                Text("tasks.editor.time", bundle: .module)
            }
            .pickerStyle(.inline)
            Button { customOpen = true } label: {
                Label { Text("tasks.editor.time.custom", bundle: .module) } icon: {
                    Image(systemName: "clock.badge.questionmark")
                }
            }
            .accessibilityIdentifier(TasksIdentifiers.editorTimeCustom)
        } label: {
            TaskPropertyLabel(
                symbol: "clock",
                title: draft.timeFrom.map(WorkFormatting.clock),
                tint: draft.timeFrom == nil ? nil : Theme.Colors.accent
            )
        }
        .propertyButton(isChip: draft.timeFrom != nil)
        .glassPopover(isPresented: $customOpen, arrowEdge: .bottom) { customPicker }
        .accessibilityLabel(Text("tasks.editor.time", bundle: .module))
        .accessibilityValue(Text(draft.timeFrom.map(WorkFormatting.clock) ?? ""))
        .accessibilityIdentifier(TasksIdentifiers.editorTime)
    }
}

// MARK: - Subviews
private extension TaskTimeButton {

    var customPicker: some View {
        DatePicker(selection: customTime, displayedComponents: .hourAndMinute) {
            Text("tasks.editor.time", bundle: .module)
        }
        .wheelDatePicker()
        .labelsHidden()
        .padding(Theme.Spacing.small)
        .frame(minWidth: 220)
        .accessibilityIdentifier(TasksIdentifiers.editorTimePicker)
    }
}

// MARK: - State
private extension TaskTimeButton {

    /// The set time when it is none of the offered ones, so the menu can mark it.
    var custom: String? {
        guard let time = draft.timeFrom, !TaskTimeChoice.allCases.contains(where: { $0.time == time }) else {
            return nil
        }
        return time
    }

    var time: Binding<String?> {
        Binding(
            get: { draft.timeFrom },
            set: {
                draft.setTime($0)
                picked()
            }
        )
    }

    var customTime: Binding<Date> {
        Binding(
            get: { draft.timeFrom.flatMap { ClockTime.date(from: $0) } ?? .now },
            set: { draft.setTime(ClockTime.string(from: $0)) }
        )
    }
}

// MARK: - Choice titles
extension TaskTimeChoice {

    /// The time with the part of the day that names it: `9:00 Morning`.
    var title: String {
        String(
            format: String(localized: "tasks.editor.time.choice", bundle: .module),
            locale: .current,
            WorkFormatting.clock(time),
            name
        )
    }

    private var name: String {
        switch self {
        case .morning: String(localized: "tasks.editor.time.morning", bundle: .module)
        case .noon: String(localized: "tasks.editor.time.noon", bundle: .module)
        case .afternoon: String(localized: "tasks.editor.time.afternoon", bundle: .module)
        case .evening: String(localized: "tasks.editor.time.evening", bundle: .module)
        case .night: String(localized: "tasks.editor.time.night", bundle: .module)
        }
    }
}
