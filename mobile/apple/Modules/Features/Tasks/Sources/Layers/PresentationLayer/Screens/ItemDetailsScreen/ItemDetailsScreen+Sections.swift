import CoreKit
import DesignSystem
import SwiftUI

// MARK: - Schedule
extension ItemDetailsScreen {

    var scheduleSection: some View {
        Section {
            if isEvent {
                eventRows
            } else {
                taskRows
            }
        } footer: {
            if !isEvent, hasNoEnd || repeatLock != nil || ringsAsAlarm {
                VStack(alignment: .leading, spacing: Theme.Spacing.small) {
                    if hasNoEnd { Text("details.noEnd", bundle: .module) }
                    if let repeatLock { Text(LocalizedStringKey(repeatLock.hintKey), bundle: .module) }
                    if ringsAsAlarm { Text("details.reminder.alarmHint", bundle: .module) }
                }
            }
        }
    }

    private var hasNoEnd: Bool { state.timeFrom != nil && state.timeTo == nil }

    /// Shown only while the Reminder row is, so the footer never explains a row that is not there.
    private var ringsAsAlarm: Bool { state.date != nil && state.reminder == .alarm }

    /// Shown only while the Repeat row is, so the footer never explains a row that is not there.
    private var repeatLock: RepeatLock? { state.date != nil ? state.repeatLock : nil }

    @ViewBuilder private var taskRows: some View {
        LabeledContent {
            HStack(spacing: Theme.Spacing.small) {
                if state.date != nil { datePicker }
                Toggle(isOn: Binding(get: { state.date != nil }, set: { viewModel.send(.setDate($0 ? today : nil)) })) {
                    Text("details.date", bundle: .module)
                }
                .labelsHidden()
                // A repeating task keeps its day; its repeat is turned off first, under Repeat.
                .disabled(state.repeats != .never)
            }
        } label: {
            rowLabel("details.date", symbol: "calendar", tint: .red)
        }
        .accessibilityIdentifier(TasksIdentifiers.detailsDate)
        if state.date != nil {
            LabeledContent {
                HStack(spacing: Theme.Spacing.small) {
                    if state.timeFrom != nil { timePicker(.start) }
                    Toggle(isOn: Binding(get: { state.timeFrom != nil }, set: { viewModel.send(.setTimed($0)) })) {
                        Text("details.time", bundle: .module)
                    }
                    .labelsHidden()
                }
            } label: {
                rowLabel("details.time", symbol: "clock", tint: .blue)
            }
        }
        if state.timeFrom != nil {
            LabeledContent {
                HStack(spacing: Theme.Spacing.small) {
                    if state.timeTo != nil { timePicker(.end) }
                    Toggle(isOn: Binding(get: { state.timeTo != nil }, set: { viewModel.send(.setEnded($0)) })) {
                        Text("details.timeEnd", bundle: .module)
                    }
                    .labelsHidden()
                }
            } label: {
                rowLabel("details.timeEnd", symbol: "clock.badge.checkmark", tint: .indigo, detail: lastsText)
            }
        }
        if state.date != nil {
            Group {
                if state.repeatLock == nil {
                    NavigationLink(value: ItemDetailsPage.repeats) { repeatRow }
                } else {
                    // A locked repeat is read only: no chevron, greyed, explained in the footer.
                    repeatRow.foregroundStyle(.secondary)
                }
            }
            .accessibilityIdentifier(TasksIdentifiers.detailsRepeat)
            if state.canTrackHabit { habitRow }
            if state.canSkipOccurrence {
                Button {
                    skipping = true
                    viewModel.send(.skipOccurrence)
                } label: {
                    rowLabel("details.skipOccurrence", symbol: "forward.end", tint: .orange)
                }
                .listRowButton()
                .accessibilityIdentifier(TasksIdentifiers.detailsSkipOccurrence)
            }
            reminderRow
        }
    }

    /// How the task reminds its person at its moment: not at all, with a notification, or with a system alarm.
    private var reminderRow: some View {
        Picker(selection: Binding(get: { state.reminder }, set: { viewModel.send(.setReminder($0)) })) {
            ForEach(TaskReminder.allCases, id: \.self) { reminder in
                Text(LocalizedStringKey(reminder.titleKey), bundle: .module).tag(reminder)
            }
        } label: {
            rowLabel("details.reminder", symbol: reminderSymbol, tint: .orange)
        }
        .accessibilityIdentifier(TasksIdentifiers.detailsReminder)
    }

    private var reminderSymbol: String {
        switch state.reminder {
        case .off: "bell.slash"
        case .notification: "bell"
        case .alarm: "alarm"
        }
    }

    /// Tracks the repeating task as a habit. A task that does not repeat starts repeating every day when this is turned
    /// on, and a task whose repeat is locked cannot start one.
    private var habitRow: some View {
        Toggle(isOn: Binding(get: { state.habit }, set: { viewModel.send(.setHabit($0)) })) {
            rowLabel(
                "details.habit",
                symbol: "flame",
                tint: .orange,
                detail: String(localized: "details.habit.hint", bundle: .module)
            )
        }
        .disabled(state.habitSaving || (state.repeatLock != nil && state.repeats == .never))
        .accessibilityIdentifier(TasksIdentifiers.detailsHabit)
    }

    private var repeatRow: some View {
        LabeledContent {
            Text(RepeatRuleFormatting.title(state.repeats, rule: state.repeatRule))
                .multilineTextAlignment(.trailing)
        } label: {
            rowLabel("details.repeat", symbol: "repeat", tint: .gray)
        }
    }

    @ViewBuilder private var eventRows: some View {
        LabeledContent {
            datePicker
        } label: {
            rowLabel("details.date", symbol: "calendar", tint: .red)
        }
        .accessibilityIdentifier(TasksIdentifiers.detailsDate)
        Toggle(isOn: Binding(get: { state.allDay }, set: { viewModel.send(.setAllDay($0)) })) {
            rowLabel("details.allDay", symbol: "sun.max", tint: .orange)
        }
        if !state.allDay {
            LabeledContent {
                timePicker(.start)
            } label: {
                rowLabel("details.start", symbol: "clock", tint: .blue)
            }
            LabeledContent {
                timePicker(.end)
            } label: {
                rowLabel("details.end", symbol: "clock.badge.checkmark", tint: .indigo, detail: lastsText)
            }
        }
        if let rule = state.repeatRule { seriesRows(rule) }
    }

    /// How the event's series repeats, and the day it ends, which can be set or removed here; a series cannot end
    /// before the event shown.
    @ViewBuilder
    private func seriesRows(_ rule: RepeatRule) -> some View {
        LabeledContent {
            Text(RepeatRuleFormatting.title(rule)).multilineTextAlignment(.trailing)
        } label: {
            rowLabel("details.repeat", symbol: "repeat", tint: .gray)
        }
        .accessibilityIdentifier(TasksIdentifiers.detailsRepeat)
        LabeledContent {
            HStack(spacing: Theme.Spacing.small) {
                if state.seriesEnd != nil {
                    DatePicker(selection: seriesEnd, in: firstSeriesEnd..., displayedComponents: .date) {
                        Text("details.repeatEnd", bundle: .module)
                    }
                    .labelsHidden()
                } else {
                    Text("details.repeatEnd.never", bundle: .module).foregroundStyle(Theme.Colors.secondaryText)
                }
                Toggle(
                    isOn: Binding(
                        get: { state.seriesEnd != nil },
                        set: { viewModel.send(.setSeriesEnd($0 ? state.date ?? today : nil)) }
                    )
                ) {
                    Text("details.repeatEnd", bundle: .module)
                }
                .labelsHidden()
            }
        } label: {
            rowLabel("details.repeatEnd", symbol: "calendar.badge.checkmark", tint: .gray)
        }
        .accessibilityIdentifier(TasksIdentifiers.detailsRepeatEnd)
    }

    private var seriesEnd: Binding<Date> {
        Binding(
            get: { IsoDay.date(from: state.seriesEnd ?? state.date ?? today) ?? .now },
            set: { viewModel.send(.setSeriesEnd(IsoDay.string(from: $0))) }
        )
    }

    /// The day of the event shown, the earliest its series may end on.
    private var firstSeriesEnd: Date {
        IsoDay.date(from: state.date ?? today) ?? .now
    }
}

// MARK: - Relations
extension ItemDetailsScreen {

    var relationsSection: some View {
        Section {
            linked(subject: .project, link: state.projectLink) {
                NavigationLink(value: ItemDetailsPage.project) {
                    LabeledContent {
                        Text(state.project?.title ?? String(localized: "details.none", bundle: .module))
                    } label: {
                        rowLabel("details.project", symbol: "folder", tint: .purple)
                    }
                }
                .accessibilityIdentifier(TasksIdentifiers.detailsProject)
            }
            linked(subject: .people, link: state.peopleLink) {
                NavigationLink(value: ItemDetailsPage.people) {
                    LabeledContent {
                        Text(peopleText).lineLimit(1)
                    } label: {
                        rowLabel("details.people", symbol: "person.2", tint: .teal)
                    }
                }
                .accessibilityIdentifier(TasksIdentifiers.detailsPeople)
            }
            if isEvent { companyRow }
            if !isEvent { flagRow }
        }
    }

    private func linked(
        subject: LinkSubject,
        link: ValueLink?,
        @ViewBuilder row: () -> some View
    ) -> some View {
        HStack(spacing: Theme.Spacing.small) {
            row()
            if let link, let value = subject.linkedValue, link.state != .derived {
                LinkPill(
                    subject: subject,
                    link: link,
                    unlink: { viewModel.send(.unlink(value)) },
                    relink: { viewModel.send(.relink(value)) }
                )
            }
        }
    }

    private var companyRow: some View {
        HStack(spacing: Theme.Spacing.small) {
            LabeledContent {
                Text(state.company?.title ?? String(localized: "details.noCompany", bundle: .module))
            } label: {
                rowLabel("details.company", symbol: "building.2", tint: .indigo)
            }
            LinkPill(subject: .company, link: ValueLink(state: .derived), unlink: {}, relink: {})
        }
    }

    private var flagRow: some View {
        Toggle(isOn: Binding(get: { state.flagged }, set: { viewModel.send(.setFlagged($0)) })) {
            rowLabel("details.flag", symbol: "flag.fill", tint: .orange)
        }
    }

    /// The label of a row: the icon tile, the title and, under it, a line of detail.
    func rowLabel(_ title: LocalizedStringKey, symbol: String, tint: Color, detail: String? = nil) -> some View {
        Label {
            Text(title, bundle: .module)
            if let detail { Text(detail) }
        } icon: {
            AppIconTile(symbol: symbol, tint: tint, size: 28)
        }
    }
}

// MARK: - Hosts and files
extension ItemDetailsScreen {

    var hostSection: some View {
        Section {
            ForEach(state.hostEvents) { event in
                Label {
                    Text(inEventText(event.title))
                } icon: {
                    Image(systemName: "calendar")
                }
            }
        } footer: {
            Text("details.inEvent.hint", bundle: .module)
        }
    }

    var filesSection: some View {
        Section {
            ForEach(state.files) { file in
                HStack(spacing: Theme.Spacing.small) {
                    Image(systemName: "doc").foregroundStyle(Theme.Colors.secondaryText)
                    Text(file.title)
                    Spacer()
                    Button { viewModel.send(.removeFile(file.id)) } label: {
                        Image(systemName: "minus.circle").foregroundStyle(Theme.Colors.destructive)
                    }
                    .buttonStyle(.borderless)
                    .accessibilityLabel(removeFileLabel(file.title))
                }
            }
        } header: {
            Text("details.files", bundle: .module)
        }
    }

    private func inEventText(_ title: String) -> String {
        String(format: String(localized: "details.inEvent", bundle: .module), locale: .current, title)
    }

    private func removeFileLabel(_ name: String) -> String {
        String(format: String(localized: "details.removeFile", bundle: .module), locale: .current, name)
    }
}

// MARK: - Pickers
extension ItemDetailsScreen {

    var today: String { IsoDay.today() }

    /// Where a new start time begins when the item has none.
    static var defaultTime: String { "09:00" }

    /// The native compact date picker of the item's day.
    var datePicker: some View {
        DatePicker(
            selection: Binding(
                get: { IsoDay.date(from: state.date ?? today) ?? .now },
                set: { viewModel.send(.setDate(IsoDay.string(from: $0))) }
            ),
            displayedComponents: .date
        ) {
            Text("details.date", bundle: .module)
        }
        .labelsHidden()
    }

    /// The native compact time picker of the start or the end; an end without a value starts at the start.
    func timePicker(_ target: TimeField) -> some View {
        let value = (target == .start ? state.timeFrom : state.timeTo) ?? state.timeFrom ?? Self.defaultTime
        return DatePicker(
            selection: Binding(
                get: { ClockTime.date(from: value) ?? .now },
                set: { time in
                    let text = ClockTime.string(from: time)
                    viewModel.send(target == .start ? .setTimeFrom(text) : .setTimeTo(text))
                }
            ),
            displayedComponents: .hourAndMinute
        ) {
            Text(target == .start ? "details.start" : "details.end", bundle: .module)
        }
        .labelsHidden()
    }

    /// `trvá 1 h 30 min` once the item has an end; the picker beside it shows the end itself.
    var lastsText: String? {
        guard state.timeTo != nil, let length = state.lengthMinutes else { return nil }
        return String(
            format: String(localized: "details.lasts", bundle: .module),
            locale: .current,
            WorkFormatting.length(minutes: length)
        )
    }

    var peopleText: String {
        state.people.isEmpty
            ? String(localized: "details.nobody", bundle: .module)
            : state.people.map(\.title).joined(separator: ", ")
    }
}
