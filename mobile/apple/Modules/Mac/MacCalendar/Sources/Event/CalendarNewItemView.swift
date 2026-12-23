import CoreKit
import MacKit
import SwiftUI

/// The form of a new event or task beside its drawn block, which follows what is set here. Return creates it.
struct CalendarNewItemView: View {

    // MARK: - Dependencies
    @ObservedObject var form: CalendarNewItem
    @ObservedObject private var store: CalendarNewItem.Store
    @Binding var draft: CalendarDraft
    /// Creates what is filled in and closes the form.
    let submit: () -> Void
    let cancel: () -> Void
    @FocusState private var isNaming: Bool

    // MARK: - Init
    init(
        form: CalendarNewItem, draft: Binding<CalendarDraft>, submit: @escaping () -> Void,
        cancel: @escaping () -> Void
    ) {
        self.form = form
        store = form.store
        _draft = draft
        self.submit = submit
        self.cancel = cancel
    }

    private var isEvent: Bool { form.kind == .event }

    /// A task without a project is grey.
    private var color: String { isEvent ? form.calendar?.color ?? "" : "#8E8E93" }

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            VStack(alignment: .leading, spacing: 10) {
                kindPicker
                heading
                Divider()
                schedule
                options
                Divider()
                texts
                if case .failed(let failure) = store.state.phase { problem(failure) }
            }
            .padding(14)
            Divider()
            footer
        }
        .onChange(of: form.title, initial: true) { _, title in draft.title = title }
        .onChange(of: draft) { form.edited(draft) }
        .onChange(of: color, initial: true) { _, color in draft.color = color }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacCalendarIdentifiers.newItem)
    }
}

// MARK: - Heading
private extension CalendarNewItemView {

    var kindPicker: some View {
        Picker(selection: $form.kind) {
            Text("newItem.kind.event", bundle: .module).tag(NewItemKind.event)
            Text("newItem.kind.task", bundle: .module).tag(NewItemKind.task)
        } label: {
            Text("newItem.kind", bundle: .module)
        }
        .pickerStyle(.segmented)
        .labelsHidden()
        .controlSize(.small)
        .frame(maxWidth: .infinity)
        .accessibilityIdentifier(MacCalendarIdentifiers.newItemKind)
    }

    var heading: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .firstTextBaseline, spacing: 7) {
                TextField(text: $form.title) {
                    Text(isEvent ? "newItem.name.event" : "newItem.name.task", bundle: .module)
                }
                .textFieldStyle(.plain)
                .font(.system(size: 16, weight: .semibold))
                .focused($isNaming)
                .macInitialFocus($isNaming)
                .onSubmit(submit)
                .accessibilityIdentifier(MacCalendarIdentifiers.newItemTitle)
                if isEvent { calendarMenu }
            }
            if isEvent {
                TextField(text: $form.place) { Text("newItem.place.prompt", bundle: .module) }
                    .textFieldStyle(.plain)
                    .onSubmit(submit)
                    .accessibilityIdentifier(MacCalendarIdentifiers.newItemPlace)
            }
        }
    }

    var calendarMenu: some View {
        Menu {
            ForEach(Array(store.state.groups.enumerated()), id: \.offset) { _, group in
                Section(title(of: group)) {
                    ForEach(group.calendars) { calendar in
                        Button { form.calendarId = calendar.id } label: {
                            Label { Text(verbatim: calendar.name) } icon: { CalendarDot(color: calendar.color).image }
                        }
                    }
                }
            }
        } label: {
            HStack(spacing: 3) {
                CalendarDot(color: form.calendar?.color ?? "")
                Image(systemName: "chevron.up.chevron.down").font(.system(size: 8, weight: .semibold))
            }
        }
        .menuStyle(.button)
        .buttonStyle(.macQuiet)
        .menuIndicator(.hidden)
        .fixedSize()
        .macHelp(Text(verbatim: CalendarItem.words("calendar.editor.calendar", form.calendar?.name ?? "")))
        .accessibilityIdentifier(MacCalendarIdentifiers.newItemCalendar)
    }

    func title(of group: NewItemCalendarGroup) -> String {
        guard let account = group.account else { return String(localized: "calendars.group.own", bundle: .module) }
        let parts = [account.name, account.address].compactMap { $0 }.filter { !$0.isEmpty }
        return parts.isEmpty ? String(localized: "calendars.account.unnamed", bundle: .module)
            : parts.joined(separator: " · ")
    }
}

// MARK: - Schedule
private extension CalendarNewItemView {

    var schedule: some View {
        VStack(alignment: .leading, spacing: 5) {
            CalendarFormRow(label: "newItem.allDay") {
                Toggle(isOn: Binding(get: { draft.allDay }, set: { draft.setAllDay($0) })) {
                    Text("newItem.allDay", bundle: .module)
                }
                    .toggleStyle(.checkbox)
                    .labelsHidden()
                    .accessibilityIdentifier(MacCalendarIdentifiers.newItemAllDay)
            }
            CalendarFormRow(label: isEvent ? "newItem.start" : "newItem.date") {
                dayField(draft.day, label: isEvent ? "newItem.start" : "newItem.date") {
                    draft.moveStart(to: $0, draft.start)
                }
                if !draft.allDay {
                    timeField(draft.start, label: "newItem.start") { draft.moveStart(to: draft.day, $0) }
                }
            }
            if isEvent {
                CalendarFormRow(label: "newItem.end") {
                    dayField(shownEndDay, label: "newItem.end") { draft.moveEnd(to: $0, draft.end) }
                    if !draft.allDay {
                        timeField(draft.end, label: "newItem.end") { draft.moveEnd(to: shownEndDay, $0) }
                    }
                }
            }
        }
    }

    /// The midnight that closes a day reads as the beginning of the next one.
    var shownEndDay: CalDay {
        !draft.allDay && draft.end == CalendarFormats.minutesPerDay ? draft.endDay + 1 : draft.endDay
    }

    func dayField(_ day: CalDay, label: LocalizedStringKey, set: @escaping (CalDay) -> Void) -> some View {
        CalendarDateField(value: CalendarPickerDates.date(ofDay: day.key), components: .date, label: label) {
            CalDay(key: IsoDay.string(from: $0)).map(set)
        }
    }

    func timeField(_ minutes: Int, label: LocalizedStringKey, set: @escaping (Int) -> Void) -> some View {
        CalendarDateField(value: CalendarPickerDates.time(minutes), components: .hourAndMinute, label: label) {
            set(CalendarPickerDates.minutes(of: $0))
        }
    }

    var options: some View {
        VStack(alignment: .leading, spacing: 5) {
            CalendarFormRow(label: "newItem.repeat") {
                Picker(selection: $form.repeatRule) {
                    ForEach(isEvent ? CalendarNewItem.eventRepeats : NewItemRepeat.allCases, id: \.self) {
                        Text(verbatim: CalendarNewItem.name(of: $0)).tag($0)
                    }
                } label: {
                    Text("newItem.repeat", bundle: .module)
                }
                .labelsHidden()
                .buttonStyle(.borderless)
                .fixedSize()
                .accessibilityIdentifier(MacCalendarIdentifiers.newItemRepeat)
            }
            if isEvent {
                if form.repeatRule != .never { repeatEnd }
                CalendarFormRow(label: "newItem.alert") {
                    CalendarDurationMenu(
                        label: "newItem.alert",
                        minutes: form.alertMinutes,
                        choices: draft.allDay ? CalendarDurations.allDayAlerts : CalendarDurations.timedAlerts,
                        name: { CalendarDurations.alert($0, allDay: draft.allDay) },
                        choose: { form.alertMinutes = $0 }
                    )
                }
                if !draft.allDay {
                    CalendarFormRow(label: "newItem.travel") {
                        CalendarDurationMenu(
                            label: "newItem.travel", minutes: form.travelMinutes, choices: CalendarDurations.travels,
                            name: CalendarDurations.travel, choose: { form.travelMinutes = $0 }
                        )
                    }
                }
            } else {
                CalendarFormRow(label: "newItem.flag") {
                    Toggle(isOn: $form.isFlagged) { Text("newItem.flag", bundle: .module) }
                        .toggleStyle(.checkbox)
                        .labelsHidden()
                }
            }
        }
    }

    var repeatEnd: some View {
        CalendarFormRow(label: "newItem.repeatEnd") {
            Picker(selection: Binding(
                get: { form.repeatEnd != nil }, set: { form.repeatEnd = $0 ? draft.endDay.key : nil }
            )) {
                Text("newItem.repeatEnd.never", bundle: .module).tag(false)
                Text("newItem.repeatEnd.onDate", bundle: .module).tag(true)
            } label: {
                Text("newItem.repeatEnd", bundle: .module)
            }
            .labelsHidden()
            .buttonStyle(.borderless)
            .fixedSize()
            if let end = form.repeatEnd {
                CalendarDateField(
                    value: CalendarPickerDates.date(ofDay: end), components: .date,
                    from: CalendarPickerDates.date(ofDay: draft.day.key), label: "newItem.repeatEnd"
                ) {
                    form.repeatEnd = IsoDay.string(from: $0)
                }
            }
        }
    }
}

// MARK: - Texts and footer
private extension CalendarNewItemView {

    var texts: some View {
        VStack(alignment: .leading, spacing: 6) {
            TextField(text: $form.notes, axis: .vertical) { Text("newItem.notes", bundle: .module) }
                .lineLimit(1...6)
                .accessibilityIdentifier(MacCalendarIdentifiers.newItemNotes)
            if isEvent {
                TextField(text: $form.url) { Text("newItem.url", bundle: .module) }
                    .onSubmit(submit)
                    .accessibilityIdentifier(MacCalendarIdentifiers.newItemUrl)
            }
        }
        .textFieldStyle(.plain)
    }

    func problem(_ failure: FailureKind?) -> some View {
        Label {
            if failure == .rejected {
                Text("newItem.rejected", bundle: .module)
            } else {
                Text(verbatim: failure.macMessage)
            }
        } icon: {
            Image(systemName: "exclamationmark.triangle.fill")
        }
        .foregroundStyle(.red)
        .accessibilityIdentifier(MacCalendarIdentifiers.newItemFailure)
    }

    var footer: some View {
        HStack {
            Spacer()
            Button(action: cancel) { Text("newItem.cancel", bundle: .module) }
                .buttonStyle(.macQuiet)
                .keyboardShortcut(.cancelAction)
                .accessibilityIdentifier(MacCalendarIdentifiers.newItemCancel)
            Button(action: submit) { Text("newItem.add", bundle: .module) }
                .buttonStyle(.macPrimary)
                .keyboardShortcut(.defaultAction)
                .disabled(!form.hasTitle || store.state.phase == .saving)
                .accessibilityIdentifier(MacCalendarIdentifiers.newItemAdd)
        }
        .padding(10)
    }
}
