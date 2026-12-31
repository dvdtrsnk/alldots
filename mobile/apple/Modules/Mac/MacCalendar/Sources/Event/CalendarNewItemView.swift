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
    @State private var picksProject = false
    @State private var picksAssignees = false
    @Environment(\.calendarMemberPicker)
    private var memberPicker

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

    /// An item of a shared project has the colour of its events; else an event has its calendar's and a task is grey.
    private var color: String {
        if let project = form.project, project.spaceId != nil { return project.eventColor ?? "" }
        return isEvent ? form.calendar?.color ?? "" : "#8E8E93"
    }

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            VStack(alignment: .leading, spacing: 10) {
                kindPicker
                if !store.state.projects.isEmpty { projectRows }
                heading
                CalendarLine()
                schedule
                options
                CalendarLine()
                texts
                if case .failed(let failure) = store.state.phase { problem(failure) }
            }
            .padding(14)
            CalendarLine()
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
        .macSegments(.small)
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
                .font(MacTypography.sectionTitle)
                .focused($isNaming)
                .macInitialFocus($isNaming)
                .onSubmit(submit)
                .accessibilityIdentifier(MacCalendarIdentifiers.newItemTitle)
                // The calendar of an event of a shared project is the project's.
                if isEvent, form.spaceId == nil { calendarMenu }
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
            // A calendar of a shared project is chosen with its project.
            ForEach(Array(store.state.groups.filter { $0.space == nil }.enumerated()), id: \.offset) { _, group in
                Section(title(of: group)) {
                    ForEach(group.calendars) { calendar in
                        Button { form.calendarId = calendar.id } label: {
                            Label { Text(verbatim: calendar.name) } icon: { CalendarDot(color: calendar.color).image }
                        }
                    }
                }
            }
        } label: {
            CalendarDot(color: form.calendar?.color ?? "").menuLabel
        }
        .menuStyle(.button)
        .macButton(.quiet)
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

// MARK: - Project
private extension CalendarNewItemView {

    var projectRows: some View {
        VStack(alignment: .leading, spacing: 5) {
            CalendarFormRow(label: "newItem.project") {
                Button { picksProject = true } label: {
                    HStack(spacing: 5) {
                        if let project = form.project {
                            CalendarDot(color: project.color ?? "", size: 8)
                            CalendarProjectName(name: project.title, isShared: project.isShared)
                        } else {
                            Text("newItem.project.none", bundle: .module).foregroundStyle(.secondary)
                        }
                        Image(systemName: "chevron.up.chevron.down")
                            .font(.system(size: 8, weight: .semibold))
                            .foregroundStyle(.tertiary)
                    }
                }
                .buttonStyle(.plain)
                .accessibilityLabel(Text("newItem.project", bundle: .module))
                .accessibilityValue(
                    form.project.map {
                        Text(verbatim: CalendarProjectName.spoken($0.title, isShared: $0.isShared))
                    } ?? Text("newItem.project.none", bundle: .module)
                )
                .accessibilityIdentifier(MacCalendarIdentifiers.newItemProject)
                .macPopover(isPresented: $picksProject, width: 340) {
                    CalendarNewItemProjects(projects: store.state.projects, chosen: form.projectId) {
                        form.choose(projectId: $0)
                        picksProject = false
                    }
                }
            }
            if !isEvent, let spaceId = form.spaceId, let memberPicker { assigneesRow(spaceId, memberPicker) }
        }
    }

    func assigneesRow(_ spaceId: String, _ picker: @escaping CalendarMemberPicker) -> some View {
        CalendarFormRow(label: "member.assignees.title") {
            Button { picksAssignees = true } label: { Text(verbatim: assigneesTitle) }
                .buttonStyle(.plain)
                .accessibilityIdentifier(MacCalendarIdentifiers.newItemAssignees)
                .macPopover(isPresented: $picksAssignees, width: 290) {
                    picker(spaceId, form.assignees ?? store.state.me.map { [$0] } ?? []) { ids in
                        form.assignees = ids
                        picksAssignees = false
                    }
                }
        }
    }

    var assigneesTitle: String {
        guard let assignees = form.assignees else {
            return String(localized: "tasks.editor.assignees.me", bundle: .module)
        }
        if assignees.isEmpty { return String(localized: "member.assignees.none", bundle: .module) }
        return String(localized: "tasks.editor.assignees.count \(assignees.count)", bundle: .module)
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
                    .toggleStyle(.switch)
                    .controlSize(.mini)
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
                    dayField(draft.shownEndDay, label: "newItem.end") { draft.moveEndDay(to: $0) }
                    if !draft.allDay {
                        timeField(draft.end, label: "newItem.end") { draft.moveEnd(to: draft.shownEndDay, $0) }
                    }
                }
            }
        }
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
                    ForEach(NewItemRepeat.choices(for: form.kind), id: \.self) {
                        Text(verbatim: CalendarNewItem.name(of: $0)).tag($0)
                    }
                } label: {
                    Text("newItem.repeat", bundle: .module)
                }
                .labelsHidden()
                .buttonStyle(.borderless)
                .tint(.primary)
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
                        .toggleStyle(.switch)
                        .controlSize(.mini)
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
            .tint(.primary)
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
                .macButton(.quiet)
                .keyboardShortcut(.cancelAction)
                .accessibilityIdentifier(MacCalendarIdentifiers.newItemCancel)
            Button(action: submit) { Text("newItem.add", bundle: .module) }
                .macButton(.primary)
                .keyboardShortcut(.defaultAction)
                .disabled(!form.hasTitle || store.state.phase == .saving)
                .accessibilityIdentifier(MacCalendarIdentifiers.newItemAdd)
        }
        .padding(10)
    }
}
