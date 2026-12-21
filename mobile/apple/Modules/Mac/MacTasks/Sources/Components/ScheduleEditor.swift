import CoreKit
import MacKit
import SwiftUI

/// A day with an optional start and end: what a popover of a task's date edits. Days are `yyyy-MM-dd`, times `HH:mm`.
struct TaskSchedule: Equatable {

    var date: String?
    var timeFrom: String?
    var timeTo: String?

    /// The day changed; a task without a day has no time either.
    func on(_ day: String?) -> TaskSchedule {
        day == nil ? TaskSchedule() : TaskSchedule(date: day, timeFrom: timeFrom, timeTo: timeTo)
    }

    /// The start changed; without one there is no end.
    func from(_ time: String?) -> TaskSchedule {
        TaskSchedule(date: date, timeFrom: time, timeTo: time == nil ? nil : timeTo)
    }
}

/// The popover of a task's date: the near days, a month to pick any other from and, where the task has a day, its time.
/// A picked day closes the popover; a time leaves it open, because an end often follows.
struct ScheduleEditor: View {

    // MARK: - Dependencies
    let schedule: TaskSchedule
    /// Whether the day can be taken away; a repeating task keeps one.
    var allowsNoDate = true
    /// Whether the popover sets the time too.
    var hasTime = true
    /// Whether the time has an end; a task being created gets only a start.
    var hasEnd = true
    let change: (TaskSchedule) -> Void
    let close: () -> Void

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(TaskDateChoice.offered(on: .now), id: \.day) { offer in
                PopoverRow(
                    isPicked: schedule.date == offer.day,
                    identifier: MacTasksIdentifiers.dateChoicePrefix + "\(offer.choice)",
                    action: { pick(offer.day) },
                    label: {
                        PopoverSymbol(name: offer.choice.symbol)
                        Text(verbatim: offer.choice.title)
                        Spacer(minLength: 4)
                        Text(verbatim: WorkFormatting.compactDay(offer.day, today: IsoDay.today()))
                            .foregroundStyle(.tertiary)
                    }
                )
            }
            if allowsNoDate {
                PopoverRow(
                    isPicked: schedule.date == nil,
                    identifier: MacTasksIdentifiers.dateChoicePrefix + "none",
                    action: { pick(nil) },
                    label: {
                        PopoverSymbol(name: "calendar.badge.minus")
                        Text("tasks.section.noDate", bundle: .module)
                    }
                )
            }
            PopoverDivider()
            MiniCalendar(selected: Set([schedule.date].compactMap { $0 })) { pick($0) }
            if hasTime, schedule.date != nil {
                PopoverDivider()
                timeRow
            }
        }
        .padding(8)
    }
}

// MARK: - Subviews
private extension ScheduleEditor {

    var timeRow: some View {
        HStack(spacing: 6) {
            PopoverSymbol(name: "clock")
            Text("tasks.editor.time", bundle: .module)
            Spacer(minLength: 4)
            TimeField(time: schedule.timeFrom, identifier: MacTasksIdentifiers.timeFrom) {
                change(schedule.from($0))
            }
            if schedule.timeFrom != nil {
                if hasEnd {
                    Text(verbatim: "–").foregroundStyle(.tertiary)
                    TimeField(time: schedule.timeTo, identifier: MacTasksIdentifiers.timeTo) {
                        change(TaskSchedule(date: schedule.date, timeFrom: schedule.timeFrom, timeTo: $0))
                    }
                }
                Button { change(schedule.from(nil)) } label: { Image(systemName: "xmark.circle.fill") }
                    .buttonStyle(.plain)
                    .foregroundStyle(.tertiary)
                    .macHelp(Text("tasks.time.remove", bundle: .module))
                    .accessibilityIdentifier(MacTasksIdentifiers.timeRemove)
            }
        }
        .padding(.horizontal, 8)
        .frame(minHeight: 28)
    }

    func pick(_ day: String?) {
        change(schedule.on(day))
        close()
    }
}
