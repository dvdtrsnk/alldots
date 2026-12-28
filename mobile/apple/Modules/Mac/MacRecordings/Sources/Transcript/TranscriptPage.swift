import CoreKit
import DesignSystem
import ItemMoves
import MacKit
import SwiftUI

/// The transcript of a recording: what Semp wrote about it (summary, decisions, action items) and the words by
/// speaker with a search, side by side where there is room and behind a switch where there is not, over a player that
/// the words follow. A voice that is nobody yet can be given to a participant of the event.
struct TranscriptPage: View {

    // MARK: - Constants
    /// The least width that shows the notes and the words beside each other.
    private static let splitWidth: CGFloat = 860

    // MARK: - Dependencies
    private let recordingId: String
    private let spaceId: String?
    @StateObject private var store: TranscriptStore
    @Environment(\.macNavigator)
    private var navigator

    // MARK: - State
    @State private var width: CGFloat = 0
    @FocusState private var isSearching: Bool
    /// Whether the popover of the project is still on screen, until which the question about a move waits.
    @State private var isPickerOnScreen = false

    // MARK: - Init
    init(recordingId: String, spaceId: String?, models: any ScreenModelFactory) {
        self.recordingId = recordingId
        self.spaceId = spaceId
        _store = StateObject(wrappedValue: ScreenStore(models.transcript(recordingId, in: spaceId)))
    }

    // MARK: - Body
    var body: some View {
        content
            .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
            .macPage(
                title: state.phase == .content ? state.title : nil,
                breadcrumb: [MacCrumb(MacDestination.recordings.kindTitle, destination: .recordings)]
            )
            .macCommands(commands)
            .macSempSubject(subject)
            .onMacKeyDown(handle)
            .observing(store) { effect in
                switch effect {
                case .openEvent(let id): navigator.follow(.meeting(eventId: id, spaceId: spaceId))
                case .close: navigator.leave()
                }
            }
            // A change that still runs keeps the store, and with it the player, for a moment longer.
            .onDisappear { if store.currentState.player.playing { store.send(.togglePlay) } }
            // On a view of its own, so that the question and the page's other sheets do not share one.
            .background {
                Color.clear
                    .itemMoveQuestion(
                        state.move,
                        isReady: !isPickerOnScreen,
                        confirm: { store.write(.project(.confirmMove)) },
                        dismiss: { store.write(.project(.dismissMove)) }
                    )
                    .accessibilityHidden(true)
            }
            .background {
                Color.clear
                    .bringQuestion(
                        state.bring,
                        isReady: !isPickerOnScreen && state.move == ItemMoveView(),
                        confirm: { store.write(.confirmBring) },
                        onlyMe: nil,
                        cancel: { store.send(.dismissBring) }
                    )
                    .accessibilityHidden(true)
            }
            .holdsScreen(isPickerOnScreen)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(MacRecordingsIdentifiers.transcript)
    }
}

typealias TranscriptStore = ScreenStore<TranscriptState, TranscriptAction, TranscriptEffect>

// MARK: - Subviews
private extension TranscriptPage {

    var state: TranscriptState { store.state }
    var isSplit: Bool { width >= Self.splitWidth }

    @ViewBuilder var content: some View {
        switch state.phase {
        case .loading: MacStatusView(.loading)
        case .error: MacStatusView(.failure(state.failure) { store.send(.retry) })
        case .content:
            if state.readable {
                finished
                    .macNotice(failureText) { store.send(.dismissFailure) }
                    .macBottomBar { TranscriptPlayerBar(store: store) }
            } else {
                unfinished
            }
        }
    }

    @ViewBuilder var finished: some View {
        if isSplit {
            HStack(spacing: 0) {
                notes.frame(width: max(width * 0.46, 420))
                Rectangle().fill(MacColors.separator).frame(width: 1)
                TranscriptWords(store: store, isSearching: $isSearching)
            }
        } else {
            Group {
                if state.tab == .summary {
                    notes
                } else {
                    TranscriptWords(store: store, isSearching: $isSearching)
                }
            }
            .macPageBar { tabs }
        }
    }

    var notes: some View {
        TranscriptNotes(store: store, spaceId: spaceId, isPickerOnScreen: $isPickerOnScreen)
    }

    var tabs: some View {
        Picker(selection: Binding(get: { state.tab }, set: { store.send(.selectTab($0)) })) {
            Text("transcript.tab.summary", bundle: .module).tag(TranscriptTab.summary)
            Text("transcript.tab.transcript", bundle: .module).tag(TranscriptTab.transcript)
        } label: {
            Text("transcript.tabs", bundle: .module)
        }
        .macSegments()
        .padding(.vertical, 6)
        .accessibilityIdentifier(MacRecordingsIdentifiers.tabs)
    }

    /// A transcript the server is still making, or could not make.
    var unfinished: some View {
        let hasFailed = state.status == .error
        return MacStatusView(.empty(
            title: Text(verbatim: state.title),
            message: Text(hasFailed ? "transcript.failedToProcess" : "transcript.processing", bundle: .module),
            symbol: hasFailed ? "exclamationmark.triangle" : "waveform",
            action: .init(Text("transcript.refresh", bundle: .module)) { store.send(.refresh) }
        ))
    }
}

// MARK: - Commands
private extension TranscriptPage {

    var subject: SempTarget? {
        guard state.phase == .content else { return nil }
        return SempTarget(kind: .recording, title: state.title, itemId: recordingId, spaceId: spaceId)
    }

    var failureText: String? {
        state.writeFailure.map { "\(String(localized: "transcript.failed", bundle: .module)). \($0.kind.macMessage)" }
    }

    var commands: [MacCommand] {
        let isPlaying = state.player.playing
        return [
            MacCommand(
                "transcript.play",
                title: String(localized: isPlaying ? "transcript.pause" : "transcript.play", bundle: .module),
                symbol: isPlaying ? "pause" : "play",
                isEnabled: state.player.available && !state.player.failed
            ) { store.send(.togglePlay) },
            MacCommand(
                "transcript.search", title: String(localized: "transcript.search", bundle: .module),
                symbol: "magnifyingglass", menu: .edit, shortcut: MacShortcut("f"),
                isEnabled: state.phase == .content && state.readable
            ) { search() },
            MacCommand(
                "transcript.refresh", title: String(localized: "transcript.refresh", bundle: .module), menu: .view,
                shortcut: MacShortcut("r")
            ) { store.send(.refresh) }
        ]
    }

    func search() {
        if !isSplit { store.send(.selectTab(.transcript)) }
        // The field is on the page a turn after the switch to its side.
        Task { @MainActor in isSearching = true }
    }

    /// Space plays and pauses, the arrows go back and forward, as in a player.
    func handle(_ press: MacKeyPress) -> Bool {
        guard press.isPlain, state.player.available, !state.player.failed else { return false }
        switch press.key {
        case .space: store.send(.togglePlay)
        case .leftArrow: store.skip(-TranscriptPlayerBar.skip)
        case .rightArrow: store.skip(TranscriptPlayerBar.skip)
        case .upArrow, .downArrow, .return, .escape, .tab, .delete, .home, .end, .pageUp, .pageDown,
             .character: return false
        }
        return true
    }
}

// MARK: - Store
extension ScreenStore where State == TranscriptState, Action == TranscriptAction {

    /// Sends a change that a page closed meanwhile must not cancel.
    func write(_ action: TranscriptAction) {
        send(action) { $0.working || $0.move.working || $0.bring?.phase == .bringing }
    }

    /// The length of the recording: the player's once it loaded the audio, the server's until then.
    var length: Double { max(state.player.duration, Double(state.durationSeconds ?? 0)) }

    func skip(_ seconds: Double) {
        send(.seek(seconds: min(max(state.player.position + seconds, 0), length)))
    }
}

// MARK: - Preview
#Preview {
    let models = ScriptedScreenModelFactory()
    models.transcript = { _ in
        ScriptedTranscriptScreenModel(state: TranscriptState(
            phase: .content, title: "Weekly planning", date: "2026-12-21T09:02:00Z", durationSeconds: 2_720,
            status: .done, summary: "The release moves to January.", decisions: ["Release in January"],
            actionItems: [TranscriptActionRow(
                id: 1, text: "Send the plan", ownerLabel: "Eva", due: "2026-12-23", state: .open, isMine: false,
                busy: false
            )],
            segments: [TranscriptSegmentRow(
                index: 0, speaker: "s1", label: "Speaker 1", text: "Let us start with the release.", startsAt: 0,
                mapped: false, active: true
            )],
            player: TranscriptPlayer(available: true, position: 12, duration: 2_720),
            readable: true
        ))
    }
    return TranscriptPage(recordingId: "r1", spaceId: nil, models: models).frame(width: 960, height: 600)
}
