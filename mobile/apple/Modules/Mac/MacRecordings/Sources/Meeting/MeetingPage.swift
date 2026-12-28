import CoreKit
import DesignSystem
import MacKit
import MacNotes
import SwiftUI

/// The page of an event: when and where it is and who takes part, the tasks it hosts and the ones its transcripts
/// suggest, its recordings with the way to record or import one, and its notes. What the person records here belongs
/// to the event. The suggestions and the recordings belong to the Transcripts app module and are left out while it is
/// switched off. It shows on its own and inside the details of the event, which edit the event.
struct MeetingPage: View {

    // MARK: - Dependencies
    private let eventId: String
    private let spaceId: String?
    private let models: any ScreenModelFactory
    @StateObject private var store: MeetingStore
    @ObservedObject private var center = TakeCenter.shared
    @Environment(\.macNavigator)
    private var navigator
    @Environment(\.macPagePlacement)
    private var placement

    // MARK: - State
    @State private var isImporting = false
    @State private var hasTaskDraft = false
    /// The item that holds the notes. The state does not name it; the model does when it is asked for the notes.
    @State private var notesId: String?

    // MARK: - Init
    init(eventId: String, spaceId: String?, models: any ScreenModelFactory) {
        self.eventId = eventId
        self.spaceId = spaceId
        self.models = models
        _store = StateObject(wrappedValue: ScreenStore(models.meeting(eventId, in: spaceId)))
    }

    // MARK: - Body
    var body: some View {
        content
            .takeBar(for: purpose)
            .recordingImport(
                isPresented: $isImporting,
                isEnabled: center.take == nil && state.transcriptsEnabled && !state.readOnly,
                handle: importFile
            )
            .macPage(title: state.phase == .content ? state.title : nil, actions: { actions }, menu: { menu })
            .macCommands(commands)
            .macSempSubject(subject)
            .macNotice(failureText) { store.send(.dismissFailure) }
            .observing(store, onEffect: route)
            .onChange(of: center.uploads) { store.send(.refresh) }
            .onChange(of: state.phase, initial: true) { _, phase in
                if phase == .content, notesId == nil { store.send(.openNotes) }
            }
            .holdsScreen(isHeld)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(MacRecordingsIdentifiers.meeting)
    }
}

typealias MeetingStore = ScreenStore<MeetingState, MeetingAction, MeetingEffect>

// MARK: - Invited
extension MeetingState {

    /// The organizer and the attendees of the meeting who are not among `people`, by name or address.
    var invitedNames: [String] {
        guard let attendance else { return [] }
        let organizer = attendance.organizer.flatMap { $0.name ?? $0.address }
        let listed = Set(people.map(\.name))
        let linked = Set(people.map(\.id))
        let attendees = attendance.attendees.filter { !linked.contains($0.personId ?? "") }.map { $0.name ?? $0.address }
        return ([organizer] + attendees).compactMap(\.self).filter { !listed.contains($0) }
    }
}

// MARK: - Subviews
private extension MeetingPage {

    var state: MeetingState { store.state }

    @ViewBuilder var content: some View {
        switch state.phase {
        case .loading: MacStatusView(.loading)
        case .error: MacStatusView(.failure(state.failure) { store.send(.retry) })
        case .content:
            MacReadingPage {
                VStack(alignment: .leading, spacing: 30) {
                    header
                    MeetingTasks(store: store, hasDraft: $hasTaskDraft)
                    if state.transcriptsEnabled { recordings }
                    notes
                }
            }
        }
    }

    var header: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(verbatim: state.title)
                .font(placement == .tab ? MacTypography.pageTitle : MacTypography.panelTitle)
                .fixedSize(horizontal: false, vertical: true)
                .textSelection(.enabled)
            VStack(alignment: .leading, spacing: 2) {
                property("clock", "meeting.when", when)
                if !state.place.isEmpty { property("mappin.and.ellipse", "meeting.place", state.place) }
                if state.showsPeople { peopleRow }
                PropertyRow(symbol: "folder", title: Text("meeting.context.project", bundle: .module)) {
                    if let name = state.projectName { project(name) } else { placeholder("meeting.context.noProject") }
                }
                PropertyRow(symbol: "building.2", title: Text("meeting.context.company", bundle: .module)) {
                    if let name = state.companyName { value(name) } else { placeholder("meeting.context.noCompany") }
                }
            }
        }
    }

    var peopleRow: some View {
        PropertyRow(symbol: "person.2", title: Text("meeting.people", bundle: .module)) {
            if state.people.isEmpty, state.invitedNames.isEmpty { placeholder("meeting.people.none") }
            ForEach(state.people) { person in
                PropertyLink(text: person.name) {
                    navigator.follow(.item(id: person.id, databaseKey: "people", spaceId: spaceId))
                }
            }
            ForEach(Array(state.invitedNames.enumerated()), id: \.offset) { _, name in value(name) }
        }
    }

    var when: String {
        let day = RecordingFormatting.eventDay(state.date) ?? ""
        let times = RecordingFormatting.eventTimes(from: state.timeFrom, to: state.timeTo)
            ?? String(localized: "meeting.allDay", bundle: .module)
        return day.isEmpty ? times : "\(day) \u{00B7} \(times)"
    }

    func property(_ symbol: String, _ title: LocalizedStringKey, _ text: String) -> some View {
        PropertyRow(symbol: symbol, title: Text(title, bundle: .module)) { value(text) }
    }

    func value(_ text: String) -> some View {
        Text(verbatim: text)
            .fixedSize(horizontal: false, vertical: true)
            .textSelection(.enabled)
            .padding(.leading, 6)
            .padding(.vertical, 5)
    }

    func project(_ name: String) -> some View {
        HStack(spacing: 6) {
            Circle().fill(Color(macHex: state.projectColor) ?? Color.secondary).frame(width: 8, height: 8)
            Text(verbatim: name)
        }
        .padding(.leading, 6)
        .padding(.vertical, 5)
    }

    func placeholder(_ key: LocalizedStringKey) -> some View {
        Text(key, bundle: .module).foregroundStyle(.tertiary).padding(.leading, 6).padding(.vertical, 5)
    }

    var recordings: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 2) {
                MeetingHeading("meeting.recordings")
                Spacer()
                if !state.readOnly { recordingButtons }
            }
            if state.recordings.isEmpty, !state.readOnly {
                Text("meeting.record.subtitle", bundle: .module)
                    .font(MacTypography.body)
                    .foregroundStyle(.tertiary)
            }
            ForEach(state.recordings) { row in
                MeetingRecording(row: row) { store.send(.openRecording(recordingId: row.id)) }
            }
        }
    }

    @ViewBuilder var recordingButtons: some View {
        Button { isImporting = true } label: {
            Label { Text("meeting.import", bundle: .module) } icon: {
                Image(systemName: "square.and.arrow.down")
            }
        }
        .macButton(.quiet)
        .disabled(center.take != nil)
        .help(Text("meeting.import.subtitle", bundle: .module))
        .accessibilityIdentifier(MacRecordingsIdentifiers.importButton)
        recordButton
    }

    var recordButton: some View {
        Button(action: record) {
            HStack(spacing: 6) {
                Circle().fill(Theme.Colors.destructive).frame(width: 9, height: 9)
                Text(state.recordings.isEmpty ? "meeting.record.first" : "meeting.record.more", bundle: .module)
                    .foregroundStyle(.primary)
            }
        }
        .macButton(.quiet)
        .disabled(center.take != nil)
        .accessibilityIdentifier(MacRecordingsIdentifiers.record)
    }

    var notes: some View {
        VStack(alignment: .leading, spacing: 10) {
            MeetingHeading("meeting.notes")
            if let notesId {
                MacNoteView(
                    source: .page(itemId: notesId, titleEditable: false),
                    models: models.content(in: spaceId),
                    title: state.title,
                    minHeight: 160
                )
            }
        }
    }
}

// MARK: - Actions
private extension MeetingPage {

    @ViewBuilder var actions: some View {
        Button { store.send(.openDetails) } label: { Image(systemName: "info.circle") }
            .macHelp(Text("meeting.details", bundle: .module))
            .accessibilityIdentifier(MacRecordingsIdentifiers.details)
    }

    @ViewBuilder var menu: some View {
        Button { store.send(.openDetails) } label: { Text("meeting.details", bundle: .module) }
        if let notesId {
            Button { navigator.follow(.note(itemId: notesId, spaceId: spaceId)) } label: {
                Text("meeting.notes.open", bundle: .module)
            }
        }
        Button { store.send(.refresh) } label: { Text("recordings.refresh", bundle: .module) }
    }

    var commands: [MacCommand] {
        [
            MacCommand(
                "meeting.refresh", title: String(localized: "recordings.refresh", bundle: .module), menu: .view,
                shortcut: MacShortcut("r")
            ) { store.send(.refresh) }
        ]
    }

    var purpose: TakePurpose {
        .event(id: eventId, title: state.phase == .content ? state.title : nil, spaceId: spaceId)
    }

    /// Whether the page holds what the person started and did not send: a recording, a file or a task's title.
    var isHeld: Bool {
        isImporting || hasTaskDraft || center.take.map { $0.purpose.isFor(purpose) } == true
    }

    var subject: SempTarget? {
        guard state.phase == .content else { return nil }
        return SempTarget(kind: .event, title: state.title, itemId: notesId ?? eventId, spaceId: spaceId)
    }

    var failureText: String? {
        state.writeFailure.map { "\(String(localized: "meeting.failed", bundle: .module)). \($0.kind.macMessage)" }
    }

    func route(_ effect: MeetingEffect) {
        switch effect {
        case .showTask(let id): navigator.follow(.item(kind: .task, id: id, spaceId: spaceId))
        case .showRecording(let id): navigator.follow(.transcript(recordingId: id, spaceId: spaceId))
        case .showNotes(let id): notesId = id
        case .showDetails(let id): navigator.follow(.item(kind: .event, id: id, spaceId: spaceId))
        }
    }

    func record() { center.record(purpose, models: models) }

    func importFile(_ url: URL) { center.importFile(url, for: purpose, models: models) }
}

// MARK: - Store
extension ScreenStore where State == MeetingState, Action == MeetingAction {

    /// Sends a change that a page closed meanwhile must not cancel.
    func write(_ action: MeetingAction) {
        send(action) { $0.working }
    }

    /// Adds a task and waits until that is over, which the time limit of its requests ends. The title when it was
    /// refused, nil when the task was added.
    func addTask(_ title: String) async -> String? {
        write(.addTask(title: title))
        repeat { try? await Task.sleep(for: .milliseconds(50)) } while currentState.working
        return currentState.refusedTask
    }
}

/// The heading of a part of the page.
struct MeetingHeading: View {

    let title: LocalizedStringKey

    init(_ title: LocalizedStringKey) { self.title = title }

    var body: some View {
        Text(title, bundle: .module).font(MacTypography.sectionTitle).accessibilityAddTraits(.isHeader)
    }
}

/// One recording of the event: when and how long, and what it was about once it is transcribed.
private struct MeetingRecording: View {

    // MARK: - Dependencies
    let row: RecordingRow
    let open: () -> Void

    // MARK: - Body
    var body: some View {
        Button(action: open) {
            HStack(alignment: .top, spacing: 10) {
                Image(systemName: "waveform")
                    .foregroundStyle(.secondary)
                    .frame(width: 18, height: 18)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 8) {
                        Text("meeting.recording.open", bundle: .module).font(MacTypography.bodyStrong)
                        Text(verbatim: details).font(MacTypography.caption).foregroundStyle(.secondary)
                    }
                    if row.status == .error {
                        Text("recording.chip.failed", bundle: .module).foregroundStyle(Theme.Colors.destructive)
                    } else if row.processing {
                        HStack(spacing: 6) {
                            ProgressView().controlSize(.mini)
                            Text("meeting.recording.processing", bundle: .module)
                        }
                        .foregroundStyle(.secondary)
                    } else if let summary = row.shortSummary {
                        Text(verbatim: summary)
                            .foregroundStyle(.secondary)
                            .lineLimit(3)
                            .multilineTextAlignment(.leading)
                    }
                }
                Spacer(minLength: 0)
            }
            .font(MacTypography.body)
            .padding(8)
            .macRow()
        }
        .buttonStyle(.plain)
        .padding(.horizontal, -8)
        .accessibilityIdentifier(MacRecordingsIdentifiers.rowPrefix + row.id)
    }

    private var details: String {
        [RecordingFormatting.when(row.date), row.durationSeconds.map(RecordingFormatting.clock)]
            .compactMap { $0 }
            .joined(separator: " \u{00B7} ")
    }
}

// MARK: - Preview
#Preview {
    let models = ScriptedScreenModelFactory()
    models.meeting = { _ in
        ScriptedMeetingScreenModel(state: MeetingState(
            phase: .content, title: "Weekly planning", place: "Office", date: "2026-12-21", timeFrom: "10:00",
            timeTo: "11:00", projectName: "Web", people: [MeetingPersonRow(id: "p1", name: "Eva")],
            tasks: [
                MeetingTaskRow(id: "t1", title: "Send the plan", status: .open, detail: nil, busy: false),
                MeetingTaskRow(id: "t2", title: "Book a room", status: .done, detail: nil, busy: false)
            ],
            recordings: [.preview], transcriptsEnabled: true
        ))
    }
    return MeetingPage(eventId: "e1", spaceId: nil, models: models).frame(width: 720, height: 700)
}

// MARK: - Preview
#Preview("Shared project, read only") {
    let models = ScriptedScreenModelFactory()
    models.space = { spaceId in
        let space = ScriptedSpaceScreenModelFactory(spaceId)
        space.meeting = { _ in
            ScriptedMeetingScreenModel(state: MeetingState(
                phase: .content, title: "Roof inspection", date: "2026-12-28", projectName: "Cottage",
                transcriptsEnabled: true, inSpace: true, readOnly: true
            ))
        }
        return space
    }
    return MeetingPage(eventId: "e1", spaceId: "s1", models: models).frame(width: 720, height: 520)
}
