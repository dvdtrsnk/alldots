import CoreKit
import DesignSystem
import SwiftUI
import UniformTypeIdentifiers

/// The recordings: the list of what was recorded, newest first, the record button that starts a recording without an
/// event, and an import of a file. Semp pairs a recording without an event with the meeting that was running. In a
/// space a member who can only read has no recorder and no import.
struct RecordingsScreen: View {

    // MARK: - Dependencies
    @StateObject private var viewModel: RecordingsViewModel
    @StateObject private var recorder: RecorderViewModel

    // MARK: - State
    @State private var importing = false
    @StateObject private var leaving = RecordingLeaveQuestion()
    @Environment(\.dismiss)
    private var dismiss

    // MARK: - Init
    /// Both view models run once per screen, when SwiftUI creates the state objects.
    init(
        viewModel: @autoclosure @escaping () -> RecordingsViewModel,
        recorder: @autoclosure @escaping () -> RecorderViewModel
    ) {
        _viewModel = StateObject(wrappedValue: viewModel())
        _recorder = StateObject(wrappedValue: recorder())
    }

    // MARK: - Texts
    /// The sentence that names the projects whose recordings could not be read; nil when every one was read.
    /// `bundle` and `locale` are those of the text.
    static func unavailableText(_ projects: [String], bundle: Bundle = .module, locale: Locale = .current) -> String? {
        guard !projects.isEmpty else { return nil }
        let format = String(localized: "recordings.unavailable", bundle: bundle, locale: locale)
        let names = projects.formatted(.list(type: .and).locale(locale))
        return String(format: format, locale: locale, names)
    }

    // MARK: - Body
    var body: some View {
        content
            .background(Theme.Colors.groupedBackground)
            .navigationTitle(Text("recordings.title", bundle: .module))
            .navigationBarBackButtonHidden(recorder.state.holdsATake)
            .toolbar { if recorder.state.holdsATake { backButton } }
            .trailingBarItems(barItems)
            .safeAreaInset(edge: .bottom) {
                if viewModel.state.showsRecorder(recorder.state) {
                    RecorderPanel(recorder: recorder, context: .noEvent, showsRecordButton: !viewModel.state.readOnly)
                }
            }
            .fileImporter(isPresented: $importing, allowedContentTypes: [.audio, .movie]) { result in
                if case .success(let url) = result { recorder.sendImport(of: url) }
            }
            .tellsRecordingEnd(recorder, after: leaving)
            .onChange(of: recorder.state.holdsATake, initial: true) { leaving.follow(recorder) }
            .asksBeforeLeavingRecording(leaving)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(RecordingsIdentifiers.recordingsScreen)
            .holdsScreen(recorder.state.phase != .idle || importing)
            .observing(leavingWhen: viewModel.leaves(recorder: recorder.state)) { await viewModel.observe() }
            .onAppear { viewModel.takeCurrentState() }
            .task { await recorder.observe { viewModel.send(.refresh) } }
    }
}

// MARK: - Subviews
private extension RecordingsScreen {

    /// The Back that asks first, in place of the system's while the recorder holds a take.
    var backButton: some ToolbarContent {
        PlainToolbarItem(placement: .cancellationAction) {
            // Only the action is captured: the question would keep the screen, its recorder and so the microphone.
            Button { leaving.ask { [dismiss] in dismiss() } } label: { Image(systemName: "chevron.backward") }
                .accessibilityIdentifier(RecordingsIdentifiers.back)
        }
    }

    var barItems: [BarItem] {
        guard viewModel.state.showsRecorder(recorder.state) else { return [] }
        return [.button(
            id: RecordingsIdentifiers.importButton,
            label: String(localized: "recordings.import", bundle: .module),
            systemImage: "square.and.arrow.up",
            isEnabled: recorder.state.phase == .idle
        ) { importing = true }]
    }

    @ViewBuilder var content: some View {
        switch viewModel.state.phase {
        case .loading:
            StatusView(.loading)
        case .error:
            StatusView(
                .failure(
                    message: Text(FailureKind.message(for: viewModel.state.failure)),
                    retry: { viewModel.send(.retry) }
                )
            )
        case .content:
            if viewModel.state.recordings.isEmpty {
                emptyList
            } else {
                list
            }
        }
    }

    var emptyList: some View {
        VStack(spacing: 0) {
            if let text = Self.unavailableText(viewModel.state.unavailableProjects) {
                unavailableNotice(text).padding(Theme.Spacing.medium)
            }
            StatusView(.empty(message: Text("recordings.empty", bundle: .module), systemImage: "waveform"))
        }
    }

    func unavailableNotice(_ text: String) -> some View {
        Label {
            Text(text)
        } icon: {
            Image(systemName: "exclamationmark.triangle")
        }
        .font(.footnote)
        .foregroundStyle(Theme.Colors.secondaryText)
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier(RecordingsIdentifiers.unavailable)
    }

    var list: some View {
        List {
            Section {
                if let text = Self.unavailableText(viewModel.state.unavailableProjects) { unavailableNotice(text) }
                ForEach(viewModel.state.recordings) { row in
                    Button { viewModel.send(.open(recordingId: row.id)) } label: { RecordingRowView(row: row) }
                        .listRowButton()
                        .accessibilityIdentifier(RecordingsIdentifiers.recordingRowPrefix + row.id)
                }
            } footer: {
                Text("recordings.footer", bundle: .module)
            }
        }
        .groupedListStyle()
        .refreshesInBackground { await viewModel.refresh() }
    }
}

// MARK: - Preview
#Preview {
    NavigationStack {
        RecordingsScreen(
            viewModel: RecordingsViewModel(
                model: ScriptedRecordingsScreenModel(
                    state: RecordingsState(
                        phase: .content,
                        recordings: [
                            RecordingRow(
                                id: "r1",
                                name: "Client meeting",
                                date: "2026-10-16T10:02:00+02:00",
                                durationSeconds: 4_867,
                                status: .done,
                                pairing: .event,
                                eventName: "Client meeting",
                                shortSummary: nil,
                                processing: false
                            ),
                            RecordingRow(
                                id: "r2",
                                name: "Recording 14. 10. 13:52",
                                date: "2026-10-14T13:52:00+02:00",
                                durationSeconds: 2_830,
                                status: .processing,
                                pairing: .processing,
                                eventName: nil,
                                shortSummary: nil,
                                processing: true
                            )
                        ]
                    )
                ),
                router: PreviewRecordingsRouter()
            ),
            recorder: RecorderViewModel(model: ScriptedRecorderScreenModel(state: RecorderState()))
        )
    }
}
