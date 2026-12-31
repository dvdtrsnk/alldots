import CoreKit
import MacKit
import SwiftUI

/// When an event is: all day or from a day and a time to a day and a time.
struct CalendarEventSchedule: View {

    // MARK: - Dependencies
    let state: ItemDetailsState
    let send: (ItemDetailsAction) -> Void

    // MARK: - Body
    var body: some View {
        if state.calendarLock == nil { fields } else { texts }
    }

    /// The times of an event its calendar locks, as text.
    private var texts: some View {
        VStack(alignment: .leading, spacing: 5) {
            CalendarFormRow(label: "newItem.start") { Text(verbatim: text(first, state.timeFrom)) }
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier(MacCalendarIdentifiers.editorStart)
            CalendarFormRow(label: "newItem.end") {
                Text(verbatim: text(state.allDay ? state.endDate ?? first : last, state.timeTo))
            }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(MacCalendarIdentifiers.editorEnd)
        }
    }

    private func text(_ day: String, _ time: String?) -> String {
        let clock = state.allDay ? nil : CalendarPickerDates.minutes(ofText: time).map(CalendarFormats.clock)
        return [CalendarItem.dayName(day), clock].compactMap { $0 }.joined(separator: " ")
    }

    private var fields: some View {
        VStack(alignment: .leading, spacing: 5) {
            CalendarFormRow(label: "newItem.allDay") {
                Toggle(isOn: Binding(get: { state.allDay }, set: { send(.setAllDay($0)) })) {
                    Text("newItem.allDay", bundle: .module)
                }
                .toggleStyle(.switch)
                .controlSize(.mini)
                .labelsHidden()
                .accessibilityIdentifier(MacCalendarIdentifiers.editorAllDay)
            }
            CalendarFormRow(label: "newItem.start") {
                CalendarDateField(
                    value: CalendarPickerDates.date(ofDay: first), components: .date, label: "newItem.start"
                ) {
                    send(.setStart(date: IsoDay.string(from: $0), time: nil))
                }
                if !state.allDay {
                    CalendarDateField(value: time(start), components: .hourAndMinute, label: "newItem.start") {
                        send(.setStart(date: first, time: CalendarPickerDates.text(of: $0)))
                    }
                }
            }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(MacCalendarIdentifiers.editorStart)
            CalendarFormRow(label: "newItem.end") {
                CalendarDateField(
                    value: CalendarPickerDates.date(ofDay: last), components: .date,
                    from: CalendarPickerDates.date(ofDay: first), label: "newItem.end"
                ) {
                    send(.setEnd(date: storedEnd(IsoDay.string(from: $0)), time: nil))
                }
                if !state.allDay {
                    CalendarDateField(value: time(end), components: .hourAndMinute, label: "newItem.end") {
                        send(.setEnd(date: last, time: CalendarPickerDates.text(of: $0)))
                    }
                }
            }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(MacCalendarIdentifiers.editorEnd)
        }
    }

    private var first: String { state.date ?? IsoDay.today() }
    private var start: Int { CalendarPickerDates.minutes(ofText: state.timeFrom) ?? 9 * 60 }
    /// An event without an end of its own is drawn for an hour.
    private var end: Int { CalendarPickerDates.minutes(ofText: state.timeTo) ?? start + 60 }

    /// The midnight that closes a day reads as the beginning of the next one.
    private var last: String { shifted(state.endDate ?? first, by: 1) }

    /// The day to write for one chosen in the field, where such a midnight belongs to the day it closes.
    func storedEnd(_ day: String) -> String { shifted(day, by: -1) }

    private func shifted(_ day: String, by days: Int) -> String {
        guard !state.allDay, state.timeTo == "24:00", let closed = CalDay(key: day) else { return day }
        return (closed + days).key
    }

    private func time(_ minutes: Int) -> Date { CalendarPickerDates.time(minutes) }
}

/// The repeat, the alert and the travel time of an event.
struct CalendarEventOptions: View {

    // MARK: - Dependencies
    let state: ItemDetailsState
    var canEdit = true
    /// The alert and the travel time can be set even where the event cannot be changed.
    var hasOwnValues = false
    let send: (ItemDetailsAction) -> Void

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            if let rule = state.repeatRule {
                CalendarFormRow(label: "newItem.repeat") {
                    Text(verbatim: CalendarRepeatWords.title(rule)).lineLimit(2)
                }
                .accessibilityIdentifier(MacCalendarIdentifiers.editorRepeat)
                CalendarFormRow(label: "newItem.repeatEnd") {
                    if state.calendarLock == nil { seriesEnd.disabled(!canEdit) } else { seriesEndText }
                }
            }
            CalendarFormRow(label: "newItem.alert") {
                CalendarDurationMenu(
                    label: "newItem.alert",
                    minutes: state.alertMinutes,
                    choices: state.allDay ? CalendarDurations.allDayAlerts : CalendarDurations.timedAlerts,
                    name: { CalendarDurations.alert($0, allDay: state.allDay) },
                    choose: { send(.setAlert($0)) }
                )
                .accessibilityIdentifier(MacCalendarIdentifiers.editorAlert)
                .disabled(!canEdit && !hasOwnValues)
            }
            if !state.allDay {
                CalendarFormRow(label: "newItem.travel") {
                    CalendarDurationMenu(
                        label: "newItem.travel", minutes: state.travelMinutes, choices: CalendarDurations.travels,
                        name: CalendarDurations.travel, choose: { send(.setTravel($0)) }
                    )
                    .accessibilityIdentifier(MacCalendarIdentifiers.editorTravel)
                    .disabled(!canEdit && !hasOwnValues)
                }
            }
        }
    }

    @ViewBuilder private var seriesEndText: some View {
        if let end = state.seriesEnd {
            Text(verbatim: CalendarItem.dayName(end))
        } else {
            Text("newItem.repeatEnd.never", bundle: .module)
        }
    }

    /// The last day of the series, no earlier than the event shown.
    private var seriesEnd: some View {
        HStack(spacing: 6) {
            Picker(selection: Binding(
                get: { state.seriesEnd != nil },
                set: { send(.setSeriesEnd($0 ? state.date : nil)) }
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
            .accessibilityIdentifier(MacCalendarIdentifiers.editorRepeatEnd)
            if let end = state.seriesEnd {
                CalendarDateField(
                    value: CalendarPickerDates.date(ofDay: end), components: .date,
                    from: state.date.map(CalendarPickerDates.date(ofDay:)), label: "newItem.repeatEnd"
                ) {
                    send(.setSeriesEnd(IsoDay.string(from: $0)))
                }
            }
        }
    }
}

/// When a task is planned: its day, its time and its end, each of which it can do without, and its flag. The rest of
/// it, such as its repeat and its reminder, is in its details.
struct CalendarTaskSchedule: View {

    // MARK: - Dependencies
    let state: ItemDetailsState
    let send: (ItemDetailsAction) -> Void

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            if let date = state.date {
                CalendarFormRow(label: "newItem.date") {
                    CalendarDateField(
                        value: CalendarPickerDates.date(ofDay: date), components: .date, label: "newItem.date"
                    ) {
                        send(.setDate(IsoDay.string(from: $0)))
                    }
                }
                CalendarFormRow(label: "newItem.start") {
                    toggle("newItem.start", isOn: state.timeFrom != nil) { send(.setTimed($0)) }
                    if let start = CalendarPickerDates.minutes(ofText: state.timeFrom) {
                        time(start, "newItem.start") { send(.setTimeFrom($0)) }
                    }
                }
                if state.timeFrom != nil {
                    CalendarFormRow(label: "newItem.end") {
                        toggle("newItem.end", isOn: state.timeTo != nil) { send(.setEnded($0)) }
                        if let end = CalendarPickerDates.minutes(ofText: state.timeTo) {
                            time(end, "newItem.end") { send(.setTimeTo($0)) }
                        }
                    }
                }
                if state.repeats != .never {
                    CalendarFormRow(label: "newItem.repeat") {
                        Text(verbatim: CalendarRepeatWords.title(state.repeats, rule: state.repeatRule)).lineLimit(2)
                    }
                }
            }
            CalendarFormRow(label: "newItem.flag") {
                toggle("newItem.flag", isOn: state.flagged) { send(.setFlagged($0)) }
                    .accessibilityIdentifier(MacCalendarIdentifiers.editorFlag)
            }
        }
    }

    private func toggle(
        _ label: LocalizedStringKey, isOn: Bool, set: @escaping (Bool) -> Void
    ) -> some View {
        Toggle(isOn: Binding(get: { isOn }, set: set)) { Text(label, bundle: .module) }
            .toggleStyle(.switch)
            .controlSize(.mini)
            .labelsHidden()
    }

    private func time(
        _ minutes: Int, _ label: LocalizedStringKey, commit: @escaping (String) -> Void
    ) -> some View {
        CalendarDateField(
            value: CalendarPickerDates.time(minutes), components: .hourAndMinute, label: label
        ) {
            commit(CalendarPickerDates.text(of: $0))
        }
    }
}

/// The project of the item: a click on its name goes there, and the menu puts the item into another one.
struct CalendarProjectRow: View {

    // MARK: - Dependencies
    let state: ItemDetailsState
    let send: (ItemDetailsAction) -> Void
    let open: (MacDestination) -> Void
    @State private var isPicking = false

    // MARK: - Body
    var body: some View {
        CalendarFormRow(label: "details.project") {
            Button { isPicking = true } label: {
                HStack(spacing: 5) {
                    if let project = state.project {
                        CalendarDot(color: project.color ?? "", size: 8)
                        CalendarProjectName(name: project.title, isShared: project.isShared)
                    } else {
                        Text("details.noProject", bundle: .module).foregroundStyle(.secondary)
                    }
                    Image(systemName: "chevron.up.chevron.down")
                        .font(.system(size: 8, weight: .semibold))
                        .foregroundStyle(.tertiary)
                }
            }
            .buttonStyle(.plain)
            .accessibilityLabel(Text("details.project", bundle: .module))
            .accessibilityValue(
                state.project.map {
                    Text(verbatim: CalendarProjectName.spoken($0.title, isShared: $0.isShared))
                } ?? Text("details.noProject", bundle: .module)
            )
            .disabled(isMoving)
            .accessibilityIdentifier(MacCalendarIdentifiers.editorProject)
            .macPopover(isPresented: $isPicking, width: 300) {
                CalendarProjectPicker(state: state, send: send) { isPicking = false }
            }
            if isMoving { ProgressView().controlSize(.mini) }
            if let project = state.project {
                Button { open(.project(id: project.id, spaceId: project.spaceId)) } label: {
                    Image(systemName: "arrow.up.right")
                }
                    .buttonStyle(.plain)
                    .font(.system(size: 9.5, weight: .semibold))
                    .foregroundStyle(.secondary)
                    .macHelp(Text("calendar.editor.openProject", bundle: .module))
            }
            if let link = state.projectLink, link.state != .derived { linkMark(link) }
        }
    }

    private var isMoving: Bool { state.move.preparing || state.move.working }

    /// The project was taken over from another item, or was and no longer is.
    private func linkMark(_ link: ValueLink) -> some View {
        let source = link.sourceTitle ?? String(localized: "link.unknownSource", bundle: .module)
        let isLinked = link.state == .inherited
        return Button { send(isLinked ? .unlink(.project) : .relink(.project)) } label: {
            Image(systemName: isLinked ? "link" : "link.badge.plus")
        }
        .buttonStyle(.plain)
        .font(.system(size: 10))
        .foregroundStyle(.secondary)
        .macHelp(Text(verbatim: CalendarItem.words(
            isLinked ? "link.inherited.project.text" : "link.broken.project.user", source
        )))
    }
}

/// The projects to choose from, narrowed by what is typed.
struct CalendarProjectPicker: View {

    // MARK: - Dependencies
    let state: ItemDetailsState
    let send: (ItemDetailsAction) -> Void
    let done: () -> Void

    // MARK: - State
    @State private var query = ""
    @FocusState private var isSearching: Bool

    // MARK: - Body
    var body: some View {
        VStack(spacing: 0) {
            MacSearchField(
                text: $query,
                prompt: String(localized: "details.project.search", bundle: .module),
                onSubmit: chooseFirst
            )
            .focused($isSearching)
            .macInitialFocus($isSearching)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(MacCalendarIdentifiers.projectSearch)
            .padding(10)
            Divider()
            switch state.choices {
            case .idle, .loading: MacStatusView(.loading).frame(height: 120)
            case .failed: MacStatusView(.failure(nil) { send(.loadChoices) }).frame(height: 150)
            case .ready: list
            }
        }
        .task { send(.loadChoices) }
        .onChange(of: query) { _, text in send(.searchProjects(text)) }
        .onDisappear { send(.searchProjects("")) }
    }

    /// Return takes the first project found, once the projects are those of what is typed.
    private func chooseFirst() {
        guard !query.isEmpty, state.projectSearch == query, let first = state.projectChoices.first else { return }
        send(.selectProject(first.id))
        done()
    }

    private var list: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 0) {
                row(id: nil, title: String(localized: "details.noProject", bundle: .module), color: nil)
                ForEach(state.projectChoices) { project in
                    row(
                        id: project.id, title: project.path.joined(separator: " › "), color: project.color,
                        isShared: project.isShared
                    )
                }
                if state.projectChoices.isEmpty {
                    Text("details.project.noMatch", bundle: .module).foregroundStyle(.secondary).padding(8)
                }
            }
            .padding(5)
        }
        .frame(height: 260)
    }

    private func row(id: String?, title: String, color: String?, isShared: Bool = false) -> some View {
        Button {
            send(.selectProject(id))
            done()
        } label: {
            HStack(spacing: 7) {
                CalendarDot(color: color ?? "#8E8E93", size: 8).opacity(id == nil ? 0.3 : 1)
                CalendarProjectName(name: title, isShared: isShared).truncationMode(.head)
                Spacer(minLength: 0)
                if state.project?.id == id { Image(systemName: "checkmark").foregroundStyle(.secondary) }
            }
            .padding(.horizontal, 7)
            .frame(height: 26)
            .macRow()
        }
        .buttonStyle(.plain)
        .help(title)
    }
}
