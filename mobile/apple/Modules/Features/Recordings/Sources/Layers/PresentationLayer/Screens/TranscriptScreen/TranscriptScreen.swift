import CoreKit
import DesignSystem
import ItemMoves
import SwiftUI

/// The transcript of a recording: the summary Semp wrote with its decisions and action items, the words by speaker with
/// a search, and a player that follows them. A voice that is nobody yet can be given to a participant of the event.
struct TranscriptScreen: View {

    // MARK: - Dependencies
    @StateObject var viewModel: TranscriptViewModel

    // MARK: - State
    @State var scrubbing: Double?
    /// Stays `true` until the sheet of the projects is gone: an alert shown over a closing sheet is dropped.
    @State private var isPickerOnScreen = false
    /// The same for the sheet of who speaks, which replaces the menu when the person has people of their own to offer.
    @State private var isSpeakerSheetOnScreen = false

    // MARK: - Init
    /// `viewModel` runs once per screen, when SwiftUI creates the state object.
    init(viewModel: @autoclosure @escaping () -> TranscriptViewModel) {
        _viewModel = StateObject(wrappedValue: viewModel())
    }

    // MARK: - Body
    var body: some View {
        content
            .itemMoveQuestion(
                viewModel.state.move,
                isReady: !isPickerOnScreen,
                confirm: { viewModel.send(.project(.confirmMove)) },
                dismiss: { viewModel.send(.project(.dismissMove)) }
            )
            .sheet(isPresented: pickerShown, onDismiss: { isPickerOnScreen = false }) { pickerSheet }
            .onChange(of: viewModel.state.picker != nil, initial: true) { _, isSet in
                if isSet { isPickerOnScreen = true }
            }
            .sheet(isPresented: speakerSheetShown, onDismiss: { isSpeakerSheetOnScreen = false }) { speakerSheet }
            .onChange(of: speakerSheetShown.wrappedValue, initial: true) { _, isSet in
                if isSet { isSpeakerSheetOnScreen = true }
            }
            .bringQuestion(
                viewModel.state.bring,
                isReady: !isPickerOnScreen && !isSpeakerSheetOnScreen && viewModel.state.writeFailure == nil,
                confirm: { viewModel.send(.confirmBring) },
                onlyMe: nil,
                cancel: { viewModel.send(.dismissBring) }
            )
            .background(Theme.Colors.groupedBackground)
            .navigationTitle(Text(viewModel.state.title))
            .inlineNavigationTitle()
            .toolbar {
                ToolbarItem(placement: .principal) { tabPicker }
            }
            .safeAreaInset(edge: .bottom) { playerBar }
            .confirmationDialog(
                Text("transcript.speakerMenu.title", bundle: .module),
                isPresented: speakerMenuShown,
                titleVisibility: .visible
            ) { speakerMenu }
            .alert(
                Text("transcript.failed", bundle: .module),
                isPresented: Binding(
                    get: { viewModel.state.writeFailure != nil },
                    set: { _ in viewModel.send(.dismissFailure) }
                )
            ) {
                Button(role: .cancel) {} label: { Text("common.ok", bundle: .module) }
            } message: {
                Text(FailureKind.message(for: viewModel.state.writeFailure?.kind))
            }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(RecordingsIdentifiers.transcriptScreen)
            .holdsScreen(isPickerOnScreen || viewModel.state.speakerMenu != nil)
            .observing(leavingWhen: viewModel.isClosing) { await viewModel.observe() }
            .onAppear { viewModel.takeCurrentState() }
    }
}

// MARK: - Subviews
extension TranscriptScreen {

    var state: TranscriptState { viewModel.state }

    @ViewBuilder var content: some View {
        switch state.phase {
        case .loading:
            StatusView(.loading)
        case .error:
            StatusView(
                .failure(message: Text(FailureKind.message(for: state.failure)), retry: { viewModel.send(.retry) })
            )
        case .content:
            if state.readable {
                transcriptList
            } else {
                unfinished
            }
        }
    }

    var tabPicker: some View {
        Picker(
            selection: Binding(get: { state.tab }, set: { viewModel.send(.selectTab($0)) }),
            content: {
                Text("transcript.tab.summary", bundle: .module).tag(TranscriptTab.summary)
                Text("transcript.tab.transcript", bundle: .module).tag(TranscriptTab.transcript)
            },
            label: { Text("transcript.tabs", bundle: .module) }
        )
        .pickerStyle(.segmented)
        .frame(maxWidth: 260)
        .accessibilityIdentifier(RecordingsIdentifiers.tabs)
    }

    /// A transcript the server is still making, or could not make.
    var unfinished: some View {
        ScrollView {
            VStack(spacing: Theme.Spacing.medium) {
                if state.status == .error {
                    Label { Text("transcript.failedToProcess", bundle: .module) } icon: {
                        Image(systemName: "exclamationmark.triangle").foregroundStyle(Theme.Colors.destructive)
                    }
                } else {
                    Text("transcript.processing", bundle: .module).foregroundStyle(Theme.Colors.secondaryText)
                }
            }
            .frame(maxWidth: .infinity)
            .padding(Theme.Spacing.large)
        }
        .refreshesInBackground { await viewModel.refresh() }
    }

    var transcriptList: some View {
        List {
            Section { header }
                .listRowBackground(Color.clear)
                .listRowInsets(EdgeInsets())
            switch state.tab {
            case .summary: summarySections
            case .transcript: transcriptSections
            }
        }
        .groupedListStyle()
        .refreshesInBackground { await viewModel.refresh() }
    }

    var header: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(state.title).font(.title.weight(.bold))
            Text(meta).font(.subheadline).foregroundStyle(Theme.Colors.secondaryText)
        }
        .padding(.horizontal, Theme.Spacing.medium)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    var meta: String {
        [
            RecordingFormatting.day(state.date),
            state.durationSeconds.map(RecordingFormatting.clock),
            RecordingFormatting.language(state.language)
        ]
        .compactMap { $0 }
        .joined(separator: " \u{00B7} ")
    }

    var pickerShown: Binding<Bool> {
        Binding(
            get: { state.picker != nil },
            set: { if !$0 && state.picker != nil { viewModel.send(.project(.closePicker)) } }
        )
    }

    var pickerSheet: some View {
        TranscriptProjectSheet(
            picker: state.picker ?? TranscriptProjectPicker(),
            currentProjectId: state.project?.id,
            send: { viewModel.send(.project($0)) }
        )
    }

    var speakerMenuShown: Binding<Bool> {
        Binding(
            // In a shared project the choice waits for its candidates: one's own people turn it into the sheet, and a
            // sheet asked for while the dialog closes is dropped.
            get: {
                state.speakerMenu != nil && state.ownCandidates.isEmpty && !(state.inSpace && state.candidatesLoading)
            },
            set: { if !$0 && state.speakerMenu != nil { viewModel.send(.closeSpeakerMenu) } }
        )
    }

    var speakerSheetShown: Binding<Bool> {
        Binding(
            get: { state.speakerMenu != nil && !state.ownCandidates.isEmpty },
            set: { if !$0 && state.speakerMenu != nil { viewModel.send(.closeSpeakerMenu) } }
        )
    }

    var speakerSheet: some View {
        SpeakerSheet(
            candidates: state.candidates,
            own: state.ownCandidates,
            clears: speakerIsMapped,
            assign: { viewModel.send(.assignSpeaker(personId: $0)) },
            close: { viewModel.send(.closeSpeakerMenu) }
        )
    }

    var speakerIsMapped: Bool {
        guard let open = state.speakerMenu else { return false }
        return state.segments.first(where: { $0.speaker == open })?.mapped == true
    }

    @ViewBuilder var speakerMenu: some View {
        ForEach(state.candidates) { candidate in
            Button { viewModel.send(.assignSpeaker(personId: candidate.personId)) } label: {
                Text(candidate.name)
            }
        }
        if speakerIsMapped {
            Button(role: .destructive) { viewModel.send(.assignSpeaker(personId: nil)) } label: {
                Text("transcript.speakerMenu.clear", bundle: .module)
            }
        }
    }
}
