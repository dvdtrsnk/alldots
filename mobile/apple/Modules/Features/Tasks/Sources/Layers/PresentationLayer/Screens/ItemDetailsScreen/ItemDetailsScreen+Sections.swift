import CoreKit
import DesignSystem
import SwiftUI

// MARK: - Schedule
extension ItemDetailsScreen {

    var scheduleSection: some View {
        Section {
            if isCalendarLocked {
                lockedRows
            } else if isEvent {
                eventRows.disabled(!controls.canEdit)
            } else {
                taskRows
            }
        } footer: {
            if let lock = state.calendarLock, isEvent {
                Text(verbatim: lock.text)
                    .accessibilityIdentifier(TasksIdentifiers.detailsLock)
            }
            let showsTaskHints = !isEvent && (hasNoEnd || repeatLock != nil || ringsAsAlarm)
            if showsTaskHints || zoneText != nil {
                VStack(alignment: .leading, spacing: Theme.Spacing.small) {
                    if let zoneText { Text(zoneText) }
                    if showsTaskHints {
                        if hasNoEnd { Text("details.noEnd", bundle: .module) }
                        if let repeatLock { Text(LocalizedStringKey(repeatLock.hintKey), bundle: .module) }
                        if ringsAsAlarm { Text("details.reminder.alarmHint", bundle: .module) }
                    }
                }
            }
        }
    }

    /// Names the zone of a space's times while the item has one and the person's clock is another.
    private var zoneText: String? {
        guard state.timeFrom != nil, let timezone = state.timezone else { return nil }
        return String(
            format: String(localized: "details.timesInZone", bundle: .module), locale: .current, timezone
        )
    }

    private var hasNoEnd: Bool { controls.offersDayTime && state.timeFrom != nil && state.timeTo == nil }

    /// Shown only while the Reminder row is, so the footer never explains a row that is not there.
    private var ringsAsAlarm: Bool {
        state.offersReminder && state.date != nil && state.reminder == .alarm
    }

    /// Shown only while the Repeat row is, so the footer never explains a row that is not there.
    private var repeatLock: RepeatLock? {
        guard state.date != nil, controls.offersRecurrence else { return nil }
        return state.repeatLock
    }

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
            .disabled(!controls.canEdit)
        } label: {
            rowLabel("details.date", symbol: "calendar", tint: .red)
        }
        .accessibilityIdentifier(TasksIdentifiers.detailsDate)
        if state.date != nil && controls.offersDayTime {
            LabeledContent {
                HStack(spacing: Theme.Spacing.small) {
                    if state.timeFrom != nil { timePicker(.start) }
                    Toggle(isOn: Binding(get: { state.timeFrom != nil }, set: { viewModel.send(.setTimed($0)) })) {
                        Text("details.time", bundle: .module)
                    }
                    .labelsHidden()
                }
                .disabled(!controls.canEdit)
            } label: {
                rowLabel("details.time", symbol: "clock", tint: .blue)
            }
        }
        if state.timeFrom != nil && controls.offersDayTime {
            LabeledContent {
                HStack(spacing: Theme.Spacing.small) {
                    if state.timeTo != nil { timePicker(.end) }
                    Toggle(isOn: Binding(get: { state.timeTo != nil }, set: { viewModel.send(.setEnded($0)) })) {
                        Text("details.timeEnd", bundle: .module)
                    }
                    .labelsHidden()
                }
                .disabled(!controls.canEdit)
            } label: {
                rowLabel("details.timeEnd", symbol: "clock.badge.checkmark", tint: .indigo, detail: lastsText)
            }
        }
        if state.date != nil {
            recurrenceRows
            if state.offersReminder { reminderRow }
        }
    }

    /// The repeat, the habit and the skip of an occurrence. A member who can only read has no repeat or skip to use,
    /// and uses the habit switch only while the task repeats.
    @ViewBuilder private var recurrenceRows: some View {
        if controls.offersRecurrence {
            Group {
                if state.repeatLock == nil {
                    NavigationLink(value: ItemDetailsPage.repeats) { repeatRow }
                        .disabled(!controls.canEdit)
                } else {
                    // A locked repeat is read only: no chevron, greyed, explained in the footer.
                    repeatRow.foregroundStyle(.secondary)
                }
            }
            .accessibilityIdentifier(TasksIdentifiers.detailsRepeat)
        }
        if state.canTrackHabit { habitRow.disabled(!controls.canTrackHabit(repeats: state.repeats)) }
        if state.canSkipOccurrence && controls.canEdit {
            Button {
                skipping = true
                viewModel.send(.skipOccurrence)
            } label: {
                rowLabel("details.skipOccurrence", symbol: "forward.end", tint: .orange)
            }
            .listRowButton()
            .accessibilityIdentifier(TasksIdentifiers.detailsSkipOccurrence)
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
            linked(subject: .project, link: state.projectLink) { projectRow }
            linked(subject: .people, link: state.peopleLink) {
                NavigationLink(value: ItemDetailsPage.people) {
                    LabeledContent {
                        Text(peopleText).lineLimit(1)
                    } label: {
                        rowLabel("details.people", symbol: "person.2", tint: .teal)
                    }
                }
                .disabled(!controls.canEditRelations)
                .accessibilityIdentifier(TasksIdentifiers.detailsPeople)
            }
            if isEvent { companyRow }
            if !isEvent { flagRow }
        }
    }

    /// The project of the item. While a move to another tenant is on its way the row waits with it.
    @ViewBuilder private var projectRow: some View {
        if state.move.working || state.move.preparing {
            HStack {
                projectContent
                ProgressView()
            }
            .accessibilityIdentifier(TasksIdentifiers.detailsProject)
        } else {
            NavigationLink(value: ItemDetailsPage.project) { projectContent }
                .disabled(!controls.canEditRelations)
                .accessibilityIdentifier(TasksIdentifiers.detailsProject)
        }
    }

    private var projectContent: some View {
        LabeledContent {
            HStack(spacing: 4) {
                Text(state.project?.title ?? String(localized: "details.none", bundle: .module))
                if state.project?.isShared == true { SharedProjectMark() }
            }
        } label: {
            rowLabel("details.project", symbol: "folder", tint: .purple)
        }
    }

    private func linked(
        subject: LinkSubject,
        link: ValueLink?,
        @ViewBuilder row: () -> some View
    ) -> some View {
        HStack(spacing: Theme.Spacing.small) {
            row()
            if let link, let value = subject.linkedValue, link.state != .derived, controls.canEditRelations {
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
        .disabled(!controls.canEditRelations)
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

    /// The native compact time picker of the start or the end; an end without a value starts at the start, and 24:00,
    /// the end of a day, reads as midnight.
    func timePicker(_ target: TimeField) -> some View {
        let value = (target == .start ? state.timeFrom : state.timeTo) ?? state.timeFrom ?? Self.defaultTime
        return DatePicker(
            selection: Binding(
                get: { ClockTime.date(from: value == "24:00" ? "00:00" : value) ?? .now },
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
