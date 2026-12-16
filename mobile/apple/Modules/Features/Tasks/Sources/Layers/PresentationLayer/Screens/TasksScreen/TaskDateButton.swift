import CoreKit
import DesignSystem
import SwiftUI

/// The date button of a task's card: a glass circle that becomes a chip with the day once one is set. Its menu
/// offers no day, today, tomorrow, the weekend, next week and a day of the person's own pick in a popover.
struct TaskDateButton: View {

    // MARK: - Dependencies
    @Binding var draft: TaskDraft
    /// Runs after a day was picked, so the card gets the keyboard back.
    let picked: () -> Void

    // MARK: - State
    @State private var customOpen = false

    // MARK: - Body
    var body: some View {
        Menu {
            Picker(selection: day) {
                Label { Text("tasks.editor.date.none", bundle: .module) } icon: { Image(systemName: "calendar") }
                    .tag(String?.none)
                ForEach(offered, id: \.day) { offer in
                    Label { Text(offer.title) } icon: { Image(systemName: Self.symbol(of: offer.day)) }
                        .tag(String?.some(offer.day))
                }
                if let custom {
                    Label { Text(WorkFormatting.dayLabel(custom, today: IsoDay.today())) } icon: {
                        Image(systemName: Self.symbol(of: custom))
                    }
                    .tag(String?.some(custom))
                }
            } label: {
                Text("tasks.editor.date", bundle: .module)
            }
            .pickerStyle(.inline)
            Button { customOpen = true } label: {
                Label { Text("tasks.editor.date.custom", bundle: .module) } icon: {
                    Image(systemName: "calendar.badge.plus")
                }
            }
            .accessibilityIdentifier(TasksIdentifiers.editorDateCustom)
        } label: {
            TaskPropertyLabel(symbol: symbol, title: chipTitle, tint: draft.date == nil ? nil : Theme.Colors.accent)
        }
        .propertyButton(isChip: draft.date != nil)
        .glassPopover(isPresented: $customOpen, arrowEdge: .bottom) { customPicker }
        .accessibilityLabel(Text("tasks.editor.date", bundle: .module))
        .accessibilityValue(Text(chipTitle ?? ""))
        .accessibilityIdentifier(TasksIdentifiers.editorDate)
    }
}

// MARK: - Subviews
private extension TaskDateButton {

    struct Offer {
        let day: String
        let title: String
    }

    var customPicker: some View {
        DatePicker(selection: customDate, displayedComponents: .date) {
            Text("tasks.editor.date", bundle: .module)
        }
        .datePickerStyle(.graphical)
        .labelsHidden()
        .padding(Theme.Spacing.small)
        .frame(minWidth: 320)
        .accessibilityIdentifier(TasksIdentifiers.editorDatePicker)
    }
}

// MARK: - State
private extension TaskDateButton {

    var today: String { IsoDay.today() }

    var offered: [Offer] {
        TaskDateChoice.offered(on: .now).map { Offer(day: $0.day, title: $0.choice.title) }
    }

    /// The set day when it is none of the offered ones, so the menu can mark it.
    var custom: String? {
        guard let date = draft.date, !offered.contains(where: { $0.day == date }) else { return nil }
        return date
    }

    var day: Binding<String?> {
        Binding(
            get: { draft.date },
            set: {
                draft.setDate($0)
                picked()
            }
        )
    }

    var customDate: Binding<Date> {
        Binding(
            get: { draft.date.flatMap(IsoDay.date(from:)) ?? .now },
            set: { draft.setDate(IsoDay.string(from: $0)) }
        )
    }

    var symbol: String { draft.date.map(Self.symbol(of:)) ?? "calendar" }

    var chipTitle: String? { draft.date.map { WorkFormatting.dayLabel($0, today: today) } }

    static func symbol(of day: String) -> String {
        TaskDraftFormat.dayNumber(day).map { "\($0).calendar" } ?? "calendar"
    }
}

// MARK: - Choice titles
extension TaskDateChoice {

    var title: String {
        switch self {
        case .today: String(localized: "day.today", bundle: .module)
        case .tomorrow: String(localized: "day.tomorrow", bundle: .module)
        case .weekend: String(localized: "tasks.editor.date.weekend", bundle: .module)
        case .nextWeek: String(localized: "tasks.editor.date.nextWeek", bundle: .module)
        }
    }
}
