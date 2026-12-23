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

    /// With the times typed into the fields, where they are times.
    func typing(from: String?, to end: String?) -> TaskSchedule {
        TaskSchedule(
            date: date,
            timeFrom: from.flatMap(TypedTime.parse) ?? timeFrom,
            timeTo: end.flatMap(TypedTime.parse) ?? timeTo
        )
    }
}

/// The popover of a task's date: the near days, a month to pick any other from and, where the task has a day, its time.
/// A picked day closes the popover; a time leaves it open, because an end often follows.
struct ScheduleEditor: View {

    // MARK: - Dependencies
    let schedule: TaskSchedule
    /// Whether the popover is about tasks of different days, none of which is the picked one.
    var hasMixedDays = false
    /// Whether the day can be taken away; a repeating task keeps one.
    var allowsNoDate = true
    /// Whether the popover sets the time too.
    var hasTime = true
    /// Whether the time has an end; a task being created gets only a start.
    var hasEnd = true
    let change: (TaskSchedule) -> Void
    let close: () -> Void

    // MARK: - State
    /// The times being typed. They are applied when their field is left, with a picked day, and as the popover closes.
    @State private var typedFrom: String?
    @State private var typedTo: String?
    /// The day the arrows are on; Return picks it.
    @State private var cursor: String?

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(TaskDateChoice.offered(on: .now), id: \.day) { offer in
                PopoverRow(
                    isPicked: schedule.date == offer.day,
                    value: WorkFormatting.compactDay(offer.day, today: IsoDay.today()),
                    identifier: MacTasksIdentifiers.dateChoicePrefix + "\(offer.choice)",
                    action: { pick(offer.day) },
                    label: {
                        PopoverSymbol(name: offer.choice.symbol)
                        Text(verbatim: offer.choice.title)
                    }
                )
            }
            if allowsNoDate {
                PopoverRow(
                    isPicked: schedule.date == nil && !hasMixedDays,
                    identifier: MacTasksIdentifiers.dateChoicePrefix + "none",
                    action: { pick(nil) },
                    label: {
                        PopoverSymbol(name: "calendar.badge.minus")
                        Text("tasks.section.noDate", bundle: .module)
                    }
                )
            }
            PopoverDivider()
            MiniCalendar(selected: Set([schedule.date].compactMap { $0 }), cursor: cursor) { pick($0) }
            if hasTime, schedule.date != nil {
                PopoverDivider()
                timeRow
            }
        }
        .padding(8)
        .background { PopoverKeys(handle: press).accessibilityHidden(true) }
        .onLeaving {
            let new = typed
            forgetTyped()
            guard new != schedule else { return false }
            change(new)
            return true
        }
    }
}

// MARK: - Subviews
private extension ScheduleEditor {

    var timeRow: some View {
        HStack(spacing: 6) {
            PopoverSymbol(name: "clock")
            Text("tasks.editor.time", bundle: .module)
            usualTimes
            Spacer(minLength: 4)
            TimeField(
                part: .start,
                time: schedule.timeFrom,
                identifier: MacTasksIdentifiers.timeFrom,
                typed: $typedFrom
            ) { change(schedule.from($0)) }
            if schedule.timeFrom != nil {
                if hasEnd {
                    Text(verbatim: "–").foregroundStyle(.tertiary)
                    TimeField(
                        part: .end,
                        time: schedule.timeTo,
                        identifier: MacTasksIdentifiers.timeTo,
                        typed: $typedTo
                    ) {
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

    /// Morning, noon and the other usual starts.
    var usualTimes: some View {
        Menu {
            ForEach(TaskTimeChoice.allCases, id: \.time) { choice in
                Button(choice.title) {
                    forgetTyped()
                    change(schedule.from(choice.time))
                }
            }
        } label: {
            Image(systemName: "chevron.down").font(.system(size: 9, weight: .semibold))
        }
        .menuStyle(.button)
        .buttonStyle(.plain)
        .menuIndicator(.hidden)
        .foregroundStyle(.secondary)
        .fixedSize()
        .macHelp(Text("tasks.time.usual", bundle: .module))
        .accessibilityIdentifier(MacTasksIdentifiers.timeUsual)
    }

    func press(_ key: PopoverKeys.Key) {
        let start = cursor ?? schedule.date ?? IsoDay.today()
        switch key {
        case .left: cursor = MonthGrid.day(start, movedBy: -1)
        case .right: cursor = MonthGrid.day(start, movedBy: 1)
        case .upward: cursor = MonthGrid.day(start, movedBy: -7)
        case .downward: cursor = MonthGrid.day(start, movedBy: 7)
        case .return: pick(start)
        }
    }

    var typed: TaskSchedule { schedule.typing(from: typedFrom, to: typedTo) }

    func forgetTyped() {
        typedFrom = nil
        typedTo = nil
    }

    func pick(_ day: String?) {
        let new = typed.on(day)
        forgetTyped()
        change(new)
        close()
    }
}
