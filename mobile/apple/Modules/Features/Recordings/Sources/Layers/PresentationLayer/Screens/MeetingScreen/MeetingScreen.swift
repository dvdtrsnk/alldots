import CoreKit
import DesignSystem
import SwiftUI
import UniformTypeIdentifiers

/// The page of an event: when and where it is, the tasks it hosts and the ones its transcripts suggest, a way to its
/// notes, its recordings with the way to record or import one, its people outside a shared project, and its project and
/// company. What the person records here belongs to the event. The app shows it beside the event's Podrobnosti, and the
/// switch between the two edits the event. The suggestions, the recordings and the recorder belong to the Transcripts
/// app module and are left out while it is switched off (`MeetingState.showsRecordings`,
/// `MeetingState.showsRecorder(_:)`), except a recorder that holds a take, which stays until the take ends.
struct MeetingScreen: View {

    // MARK: - Dependencies
    @StateObject var viewModel: MeetingViewModel
    @StateObject var recorder: RecorderViewModel
    /// The question of the sheet the page is in, which follows the page's recorder.
    let leaving: RecordingLeaveQuestion

    // MARK: - State
    @State var draft = MeetingTaskDraft()
    /// How many new tasks were sent; a change of it waits for the answer to the last one.
    @State var sentTasks = 0
    /// The [sentTasks] whose answer was taken, so that a page that appears again takes none twice.
    @State private var settledTasks = 0
    @State var importing = false

    // MARK: - Init
    /// Both view models run once per screen, when SwiftUI creates the state objects.
    init(
        viewModel: @autoclosure @escaping () -> MeetingViewModel,
        recorder: @autoclosure @escaping () -> RecorderViewModel,
        leaving: RecordingLeaveQuestion
    ) {
        _viewModel = StateObject(wrappedValue: viewModel())
        _recorder = StateObject(wrappedValue: recorder())
        self.leaving = leaving
    }

    // MARK: - Body
    var body: some View {
        content
            .background(Theme.Colors.groupedBackground)
            .navigationTitle(Text(viewModel.state.title))
            .inlineNavigationTitle()
            .navigationBarBackButtonHidden(recorder.state.busy)
            .safeAreaInset(edge: .bottom) {
                if state.showsRecorder(recorder.state) {
                    RecorderPanel(
                        recorder: recorder,
                        context: .event(title: viewModel.state.title),
                        showsRecordButton: false
                    )
                }
            }
            .fileImporter(isPresented: $importing, allowedContentTypes: [.audio, .movie]) { result in
                if case .success(let url) = result { recorder.sendImport(of: url) }
            }
            .alert(
                Text("meeting.failed", bundle: .module),
                isPresented: Binding(
                    get: { viewModel.state.writeFailure != nil },
                    set: { _ in viewModel.send(.dismissFailure) }
                )
            ) {
                Button(role: .cancel) {} label: { Text("common.ok", bundle: .module) }
            } message: {
                Text(FailureKind.message(for: viewModel.state.writeFailure?.kind))
            }
            .tellsRecordingEnd(recorder, after: leaving)
            // Also on each change, as a sheet may have forgotten the page before this one made anew told it of itself.
            .onChange(of: recorder.state.holdsATake, initial: true) { leaving.follow(recorder) }
            .task(id: sentTasks) {
                guard sentTasks > settledTasks else { return }
                let refused = await viewModel.refusedTask()
                guard !Task.isCancelled else { return }
                draft.takeBack(refused)
                settledTasks = sentTasks
            }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(RecordingsIdentifiers.meetingScreen)
            .holdsScreen(recorder.state.phase != .idle || importing || !draft.text.isEmpty)
            .tellsScreenWrites { [viewModel] in viewModel.isWriting }
            .task { await viewModel.observe() }
            .task { await recorder.observe { viewModel.send(.refresh) } }
    }
}

// MARK: - Subviews
extension MeetingScreen {

    var state: MeetingState { viewModel.state }

    @ViewBuilder var content: some View {
        switch state.phase {
        case .loading:
            StatusView(.loading)
        case .error:
            StatusView(
                .failure(message: Text(FailureKind.message(for: state.failure)), retry: { viewModel.send(.retry) })
            )
        case .content:
            List {
                headerSection
                tasksSection
                notesSection
                if state.showsRecordings { recordingsSection }
                if state.showsPeople { peopleSection }
                contextSection
            }
            .groupedListStyle()
            .refreshesInBackground { await viewModel.refresh() }
        }
    }

    var headerSection: some View {
        Section {
            VStack(alignment: .leading, spacing: 4) {
                Text(state.title).font(.title.weight(.bold))
                if !state.place.isEmpty {
                    Label { Text(state.place) } icon: { Image(systemName: "mappin.and.ellipse") }
                        .font(.subheadline)
                        .foregroundStyle(Theme.Colors.secondaryText)
                }
                Text(when).font(.subheadline).foregroundStyle(Theme.Colors.secondaryText)
            }
            .padding(.horizontal, Theme.Spacing.medium)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .listRowBackground(Color.clear)
        .listRowInsets(EdgeInsets())
    }

    var when: String {
        let day = RecordingFormatting.eventDay(state.date) ?? ""
        let times = RecordingFormatting.eventTimes(from: state.timeFrom, to: state.timeTo)
            ?? String(localized: "meeting.allDay", bundle: .module)
        return day.isEmpty ? times : "\(day) \u{00B7} \(times)"
    }
}

// MARK: - Preview
#Preview {
    NavigationStack {
        MeetingScreen(
            viewModel: MeetingViewModel(
                model: ScriptedMeetingScreenModel(
                    state: MeetingState(
                        phase: .content,
                        title: "Client meeting",
                        place: "Office",
                        date: "2026-10-16",
                        timeFrom: "10:00",
                        timeTo: "11:30",
                        projectName: "Web for the client",
                        companyName: "Novak Web",
                        people: [MeetingPersonRow(id: "p1", name: "Petr Novak")],
                        tasks: [
                            MeetingTaskRow(id: "t1", title: "Send the offer", status: .open, detail: nil, busy: false),
                            MeetingTaskRow(id: "t2", title: "Call", status: .done, detail: nil, busy: false)
                        ],
                        suggestions: [
                            MeetingSuggestionRow(
                                transcriptId: "tr1",
                                actionItemId: 0,
                                text: "Prepare wireframes",
                                ownerLabel: "Jana",
                                due: "2026-10-30",
                                busy: false
                            )
                        ],
                        transcriptsEnabled: true
                    )
                ),
                router: PreviewRecordingsRouter(),
                pageRefused: {}
            ),
            recorder: RecorderViewModel(model: ScriptedRecorderScreenModel(state: RecorderState())),
            leaving: RecordingLeaveQuestion()
        )
    }
}
