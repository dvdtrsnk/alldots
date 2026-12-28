import CoreKit
import DesignSystem
import MacKit
import SwiftUI

// MARK: - Task
extension ItemDetailsPage {

    var today: String { IsoDay.today() }

    @ViewBuilder var taskRows: some View {
        PropertyRow(title: "details.date", symbol: "calendar", tint: .red) { dateValue }
        if state.date != nil {
            PropertyRow(title: "details.time", symbol: "clock", tint: .blue) { taskTime }
            if state.timeFrom != nil, state.timeTo == nil { hint(Text("details.noEnd", bundle: .module)) }
            PropertyRow(title: "details.repeat", symbol: "repeat", tint: .gray) { repeatValue }
            if let lock = state.repeatLock { hint(Text(LocalizedStringKey(lock.hintKey), bundle: .module)) }
            if state.canTrackHabit { habitRow }
            if state.offersReminder {
                PropertyRow(title: "details.reminder", symbol: state.reminder.symbol, tint: .orange) { reminderValue }
                if state.reminder == .alarm { hint(Text("details.reminder.alarmHint", bundle: .module)) }
            }
        }
    }

    private var dateValue: some View {
        PropertyButton(
            isEmpty: state.date == nil, isReadOnly: !mayEditFields,
            identifier: MacTasksIdentifiers.detailsDate, action: {
            openEditor = .date
        }, label: {
            Text(verbatim: state.date.map { WorkFormatting.longDayLabel($0, today: today) }
                ?? String(localized: "tasks.section.noDate", bundle: .module))
        })
        .macPopover(isPresented: isOpen(.date), width: 250) {
            ScheduleEditor(
                schedule: TaskSchedule(date: state.date),
                // An event always has a day, and a repeating task keeps one until its repeat is turned off.
                allowsNoDate: !isEvent && state.repeats == .never,
                hasTime: false,
                change: { new in
                    if isEvent, let day = new.date {
                        send(.setStart(date: day, time: nil))
                    } else {
                        send(.setDate(new.date))
                    }
                },
                close: { openEditor = nil }
            )
        }
    }

    @ViewBuilder private var taskTime: some View {
        if !mayEditFields {
            readTimes
        } else if state.timeFrom == nil {
            PropertyButton(isEmpty: true, identifier: MacTasksIdentifiers.detailsAddTime, action: {
                send(.setTimed(true))
            }, label: { Text("details.time.add", bundle: .module) })
        } else {
            TimeField(part: .start, time: state.timeFrom, identifier: MacTasksIdentifiers.detailsTimeFrom) {
                send(.setTimeFrom($0))
            }
            if state.timeTo == nil {
                PropertyButton(isEmpty: true, identifier: MacTasksIdentifiers.detailsAddEnd, action: {
                    send(.setEnded(true))
                }, label: { Text("details.timeEnd.add", bundle: .module) })
            } else {
                Text(verbatim: "–").foregroundStyle(.tertiary)
                TimeField(part: .end, time: state.timeTo, identifier: MacTasksIdentifiers.detailsTimeTo) {
                    send(.setTimeTo($0))
                }
                lasts
                removal("details.timeEnd.remove", MacTasksIdentifiers.detailsRemoveEnd) { send(.setEnded(false)) }
            }
            if state.timeTo == nil {
                removal("tasks.time.remove", MacTasksIdentifiers.detailsRemoveTime) { send(.setTimed(false)) }
            }
        }
    }

    /// The times of an item the person does not change.
    @ViewBuilder var readTimes: some View {
        if let from = state.timeFrom {
            let times = [from, state.timeTo].compactMap { $0 }.joined(separator: " – ")
            readValue(times, MacTasksIdentifiers.detailsTimeFrom)
            lasts
        }
    }

    func readValue(_ text: String, _ identifier: String) -> some View {
        Text(verbatim: text).padding(.horizontal, 7).accessibilityIdentifier(identifier)
    }

    /// How long the item is, once it has an end.
    @ViewBuilder var lasts: some View {
        if let minutes = state.lengthMinutes, state.timeTo != nil {
            Text(verbatim: WorkFormatting.length(minutes: minutes))
                .font(MacTypography.caption)
                .foregroundStyle(.secondary)
                .accessibilityIdentifier(MacTasksIdentifiers.detailsLength)
        }
    }

    func removal(_ help: LocalizedStringKey, _ identifier: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: "xmark")
                .font(.system(size: 9, weight: .semibold))
                .foregroundStyle(.tertiary)
                .frame(width: 20, height: 20)
                .macRow()
        }
        .buttonStyle(.plain)
        .macHelp(Text(help, bundle: .module))
        .accessibilityIdentifier(identifier)
    }

    @ViewBuilder private var repeatValue: some View {
        let title = RepeatRuleFormatting.title(state.repeats, rule: state.repeatRule)
        if state.repeatLock == nil, mayEditFields {
            PropertyButton(isEmpty: state.repeats == .never, identifier: MacTasksIdentifiers.detailsRepeat, action: {
                openEditor = .repeats
            }, label: { Text(verbatim: title) })
            .macPopover(isPresented: isOpen(.repeats), width: 330) {
                RepeatEditor(state: state, send: send) { openEditor = nil }
            }
            if state.canSkipOccurrence {
                Button { send(.skipOccurrence) } label: { Image(systemName: "forward.end") }
                    .macButton(.icon)
                    .macHelp(Text("details.skipOccurrence", bundle: .module))
                    .accessibilityIdentifier(MacTasksIdentifiers.detailsSkipOccurrence)
            }
        } else {
            // A locked repeat is read only and explained under the row.
            Text(verbatim: title).foregroundStyle(.secondary).padding(.horizontal, 7)
                .accessibilityIdentifier(MacTasksIdentifiers.detailsRepeat)
        }
    }

    /// Tracks the repeating task as a habit. A task that does not repeat starts repeating every day when this is turned
    /// on, and a task whose repeat is locked cannot start one.
    private var habitRow: some View {
        PropertyRow(title: "details.habit", symbol: "flame", tint: .orange) {
            PropertySwitch(
                isOn: Binding(get: { state.habit }, set: { send(.setHabit($0)) }),
                label: Text("details.habit", bundle: .module),
                identifier: MacTasksIdentifiers.detailsHabit
            )
            .disabled(!state.takesHabitSwitch)
            .help(Text("details.habit.hint", bundle: .module))
        }
    }

    /// The reminder is the person's own value: neither their role nor the calendar keeps it.
    private var reminderValue: some View {
        Menu {
            Picker(selection: Binding(get: { state.reminder }, set: { send(.setReminder($0)) })) {
                ForEach(TaskReminder.allCases, id: \.self) { reminder in
                    Label { Text(verbatim: reminder.title) } icon: { Image(systemName: reminder.symbol) }.tag(reminder)
                }
            } label: {
                Text("details.reminder", bundle: .module)
            }
            .labelsHidden()
            .pickerStyle(.inline)
        } label: {
            Text(verbatim: state.reminder.title)
                .foregroundStyle(state.reminder == .off ? AnyShapeStyle(.tertiary) : AnyShapeStyle(.primary))
                .padding(.horizontal, 7)
                .frame(minHeight: 26)
                .macRow()
        }
        .menuStyle(.button)
        .buttonStyle(.plain)
        .menuIndicator(.hidden)
        .fixedSize()
        .accessibilityIdentifier(MacTasksIdentifiers.detailsReminder)
    }

    /// A sentence under a row, in the column of the values.
    func hint(_ text: Text) -> some View {
        HintText(text: text).padding(.leading, 139).padding(.bottom, 6)
    }
}

// MARK: - Habit
extension ItemDetailsState {

    /// A task that does not repeat starts repeating with the habit, which a locked repeat and a person who only reads
    /// the project refuse; the habit of a repeating task is the person's own.
    var takesHabitSwitch: Bool {
        !habitSaving && (repeats != .never || (repeatLock == nil && !readOnly))
    }
}

// MARK: - Event
extension ItemDetailsPage {

    @ViewBuilder var eventRows: some View {
        PropertyRow(title: "details.placeLabel", symbol: "mappin.and.ellipse", tint: .green) { placeValue }
        PropertyRow(title: "details.date", symbol: "calendar", tint: .red) { dateValue }
        PropertyRow(title: "details.lastDay", symbol: "calendar.badge.clock", tint: .red) { lastDayValue }
        PropertyRow(title: "details.allDay", symbol: "sun.max", tint: .orange) {
            PropertySwitch(
                isOn: Binding(get: { state.allDay }, set: { send(.setAllDay($0)) }),
                label: Text("details.allDay", bundle: .module),
                identifier: MacTasksIdentifiers.detailsAllDay
            )
            .disabled(!mayEditFields)
        }
        if !state.allDay {
            PropertyRow(title: "details.time", symbol: "clock", tint: .blue) {
                if mayEditFields {
                    TimeField(part: .start, time: state.timeFrom, identifier: MacTasksIdentifiers.detailsTimeFrom) {
                        if let day = state.date { send(.setStart(date: day, time: $0)) }
                    }
                    Text(verbatim: "–").foregroundStyle(.tertiary)
                    TimeField(part: .end, time: state.timeTo, identifier: MacTasksIdentifiers.detailsTimeTo) {
                        send(.setEnd(date: nil, time: $0))
                    }
                    lasts
                } else {
                    readTimes
                }
            }
        }
        if let lock = state.calendarLock {
            hint(Text(verbatim: lock.macText))
                .accessibilityIdentifier(MacTasksIdentifiers.detailsLock)
        }
        if let rule = state.repeatRule { seriesRows(rule) }
    }

    /// The day the event ends, when it runs past midnight or over several days.
    private var lastDayValue: some View {
        let lastDay = EventSpan.lastDay(state)
        let sameDay = String(localized: "details.lastDay.same", bundle: .module)
        return PropertyButton(
            isEmpty: lastDay == nil, isReadOnly: !mayEditFields,
            identifier: MacTasksIdentifiers.detailsLastDay, action: {
            openEditor = .lastDay
        }, label: {
            Text(verbatim: lastDay.map { WorkFormatting.longDayLabel($0, today: today) } ?? sameDay)
        })
        .macPopover(isPresented: isOpen(.lastDay), width: 250) {
            LastDayEditor(day: lastDay, none: sameDay, symbol: "calendar", earliest: state.date) { day in
                if let end = EventSpan.end(on: day, of: state) { send(end) }
                openEditor = nil
            }
        }
    }

    @ViewBuilder private var placeValue: some View {
        if mayEditFields {
            placeField
        } else {
            readValue(state.place, MacTasksIdentifiers.detailsPlace)
                .textSelection(.enabled)
        }
        if let link = PlaceLink.url(in: state.place) {
            Link(destination: link) { Image(systemName: "arrow.up.right.square") }
                .macButton(.icon)
                .macHelp(Text("details.place.open", bundle: .module))
                .accessibilityIdentifier(MacTasksIdentifiers.detailsOpenPlace)
        }
    }

    private var placeField: some View {
        WritingField(
            text: typed(.place),
            placeholder: String(localized: "details.place", bundle: .module),
            isFocused: $placeHasFocus,
            keys: .init(
                onReturn: { placeHasFocus = false },
                onEscape: {
                    session.cancel(.place)
                    placeHasFocus = false
                }
            ),
            identifier: MacTasksIdentifiers.detailsPlace
        )
        .padding(.horizontal, 7)
        .padding(.vertical, 5)
        .macRow(isSelected: placeHasFocus)
    }

    /// How the event's series repeats, and the day it ends, which can be set or removed here; a series cannot end
    /// before the event shown.
    @ViewBuilder
    private func seriesRows(_ rule: RepeatRule) -> some View {
        PropertyRow(title: "details.repeat", symbol: "repeat", tint: .gray) {
            Text(verbatim: RepeatRuleFormatting.title(rule))
                .padding(.horizontal, 7)
                .accessibilityIdentifier(MacTasksIdentifiers.detailsRepeat)
        }
        PropertyRow(title: "details.repeatEnd", symbol: "calendar.badge.checkmark", tint: .gray) {
            PropertyButton(
                isEmpty: state.seriesEnd == nil,
                isReadOnly: !mayEditFields,
                identifier: MacTasksIdentifiers.detailsRepeatEnd,
                action: {
                openEditor = .seriesEnd
                }, label: {
                Text(verbatim: state.seriesEnd.map { WorkFormatting.longDayLabel($0, today: today) }
                    ?? String(localized: "details.repeatEnd.never", bundle: .module))
            })
            .macPopover(isPresented: isOpen(.seriesEnd), width: 250) {
                LastDayEditor(
                    day: state.seriesEnd,
                    none: String(localized: "details.repeatEnd.never", bundle: .module),
                    symbol: "infinity",
                    earliest: state.date
                ) { day in
                    send(.setSeriesEnd(day))
                    openEditor = nil
                }
            }
        }
    }
}

/// Picks the day something ends, or none.
private struct LastDayEditor: View {

    // MARK: - Dependencies
    let day: String?
    let none: String
    let symbol: String
    let earliest: String?
    let pick: (String?) -> Void

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            PopoverRow(
                isPicked: day == nil,
                identifier: MacTasksIdentifiers.dateChoicePrefix + "none",
                action: { pick(nil) },
                label: {
                    PopoverSymbol(name: symbol)
                    Text(verbatim: none)
                }
            )
            PopoverDivider()
            MiniCalendar(selected: Set([day].compactMap { $0 }), earliest: earliest) { pick($0) }
        }
        .padding(8)
    }
}

/// The address of a call or a page in the text of a place.
enum PlaceLink {

    static func url(in place: String) -> URL? {
        let detector = try? NSDataDetector(types: NSTextCheckingResult.CheckingType.link.rawValue)
        let whole = NSRange(place.startIndex..., in: place)
        let url = detector?.firstMatch(in: place, range: whole)?.url
        return url.flatMap { ["http", "https"].contains($0.scheme?.lowercased()) ? $0 : nil }
    }
}

/// A small switch as the value of a property.
struct PropertySwitch: View {

    // MARK: - Dependencies
    @Binding var isOn: Bool
    let label: Text
    let identifier: String

    // MARK: - Body
    var body: some View {
        Toggle(isOn: $isOn) { label }
            .toggleStyle(.switch)
            .controlSize(.mini)
            .labelsHidden()
            .tint(Theme.Colors.appAccent)
            .padding(.horizontal, 7)
            .accessibilityIdentifier(identifier)
    }
}
