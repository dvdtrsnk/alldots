import CoreKit
import DesignSystem
import SwiftUI

/// The days a rule of specific dates repeats on. A series cannot start before its task's day, so earlier days are not
/// offered.
struct SpecificDatesPicker: View {

    // MARK: - Dependencies
    @Binding var pickedDates: Set<DateComponents>
    let start: Date
    let today: String

    // MARK: - State
    /// The day the macOS editor adds next to the listed dates.
    @State private var nextDay = Date()

    // MARK: - Body
    var body: some View {
        #if os(iOS)
        MultiDatePicker(selection: $pickedDates, in: Calendar.current.startOfDay(for: start)...) {
            Text("repeat.editor.dates", bundle: .module)
        }
        .accessibilityIdentifier(TasksIdentifiers.repeatDates)
        #else
        // macOS has no multi-date picker: one day is picked and added at a time.
        DatePicker(selection: $nextDay, in: Calendar.current.startOfDay(for: start)..., displayedComponents: .date) {
            Text("repeat.editor.dates", bundle: .module)
        }
        .accessibilityIdentifier(TasksIdentifiers.repeatDates)
        Button {
            if let components = RepeatRuleDraft.components(IsoDay.string(from: nextDay)) {
                pickedDates.insert(components)
            }
        } label: {
            Text("repeat.editor.dates.add", bundle: .module)
        }
        ForEach(days, id: \.self) { day in
            Text(WorkFormatting.longDayLabel(day, today: today))
        }
        .onDelete { offsets in
            let removed = Set(offsets.map { days[$0] })
            pickedDates = pickedDates.filter { RepeatRuleDraft.day($0).map { !removed.contains($0) } ?? true }
        }
        #endif
    }

    private var days: [String] { pickedDates.compactMap(RepeatRuleDraft.day).sorted() }
}
