import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// The recordings, newest first, as a table: what was recorded, the event it belongs to or where it is on its way to
/// a transcript, when and how long. An audio or a video file is imported by its button or by dropping it on the page.
struct RecordingsPage: View {

    // MARK: - Dependencies
    private let models: any ScreenModelFactory
    @StateObject private var store: ScreenStore<RecordingsState, RecordingsAction, RecordingsEffect>
    @ObservedObject private var center = TakeCenter.shared
    @Environment(\.macNavigator)
    private var navigator

    // MARK: - State
    @State private var cursor = MacListCursor<String>()
    @State private var isImporting = false
    @State private var width: CGFloat = 0

    // MARK: - Init
    init(models: any ScreenModelFactory) {
        self.models = models
        _store = StateObject(wrappedValue: ScreenStore(models.makeRecordings()))
    }

    // MARK: - Body
    var body: some View {
        content
            .takeBar(for: .noEvent)
            .recordingImport(isPresented: $isImporting, isEnabled: center.take == nil, handle: importFile)
            .macPage(title: String(localized: "recordings.title", bundle: .module), actions: { actions })
            .macCommands(commands)
            .observing(store) { effect in
                switch effect {
                case .openTranscript(let id, let spaceId):
                    navigator.follow(.transcript(recordingId: id, spaceId: spaceId))
                case .close: navigator.leave()
                }
            }
            .onChange(of: center.uploads) { store.send(.refresh) }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(MacRecordingsIdentifiers.page)
    }
}

// MARK: - Subviews
private extension RecordingsPage {

    var state: RecordingsState { store.state }

    @ViewBuilder var content: some View {
        switch state.phase {
        case .loading: MacStatusView(.loading)
        case .error: MacStatusView(.failure(state.failure) { store.send(.retry) })
        case .content:
            if state.recordings.isEmpty {
                VStack(spacing: 0) {
                    unavailableLine.padding(MacMetrics.Spacing.medium)
                    MacStatusView(.empty(
                        title: Text("recordings.empty", bundle: .module),
                        message: Text("recordings.footer", bundle: .module),
                        symbol: "waveform",
                        action: .init(Text("recorder.record", bundle: .module), run: record)
                    ))
                }
            } else {
                list
            }
        }
    }

    var list: some View {
        ScrollViewReader { reader in
            MacReadingPage(width: 1_080) {
                VStack(alignment: .leading, spacing: 0) {
                    Text("recordings.title", bundle: .module).font(MacTypography.pageTitle).padding(.bottom, 16)
                    unavailableLine.padding(.bottom, 12)
                    let layout = RecordingLayout(width: width)
                    RecordingTableHeader(layout: layout)
                    ForEach(state.recordings) { row in
                        RecordingLine(row: row, layout: layout, isSelected: cursor.isSelected(row.id)) {
                            cursor.select(row.id)
                            open(row.id)
                        }
                        .id(row.id)
                        .sempDraggable(SempTarget(
                            kind: .recording, title: row.name, itemId: row.id, spaceId: row.spaceId
                        ))
                        .contextMenu { menu(row) }
                    }
                    Text("recordings.footer", bundle: .module)
                        .font(MacTypography.caption)
                        .foregroundStyle(.secondary)
                        .padding(.horizontal, 8)
                        .padding(.top, 14)
                }
                .frame(minWidth: 0, maxWidth: .infinity, alignment: .leading)
                .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
            }
            .macListKeys($cursor, ids: state.recordings.map(\.id), onOpen: open)
            .onChange(of: cursor.current) { _, id in if let id { reader.scrollTo(id) } }
        }
    }

    @ViewBuilder var unavailableLine: some View {
        if !state.unavailableProjects.isEmpty {
            Label {
                Text(verbatim: String(
                    format: String(localized: "recordings.unavailable", bundle: .module),
                    locale: .current,
                    state.unavailableProjects.formatted(.list(type: .and))
                ))
            } icon: {
                Image(systemName: "exclamationmark.triangle")
            }
            .font(MacTypography.caption)
            .foregroundStyle(.secondary)
            .accessibilityIdentifier(MacRecordingsIdentifiers.unavailable)
        }
    }

    @ViewBuilder var actions: some View {
        Button { isImporting = true } label: { Image(systemName: "square.and.arrow.down") }
            .disabled(center.take != nil)
            .macHelp(Text("recordings.import", bundle: .module))
            .accessibilityIdentifier(MacRecordingsIdentifiers.importButton)
        Button(action: record) {
            HStack(spacing: 6) {
                Circle().fill(Theme.Colors.destructive).frame(width: 9, height: 9)
                Text("recorder.record", bundle: .module).foregroundStyle(.primary)
            }
        }
        .macButton(.glass)
        .disabled(center.take != nil)
        .accessibilityIdentifier(MacRecordingsIdentifiers.record)
        .macApart()
    }

    @ViewBuilder
    func menu(_ row: RecordingRow) -> some View {
        Button { open(row.id) } label: { Text("recordings.open", bundle: .module) }
        Button {
            navigator.open(.transcript(recordingId: row.id, spaceId: row.spaceId), .backgroundTab)
        } label: {
            Text("recordings.openInNewTab", bundle: .module)
        }
        Button { navigator.open(.transcript(recordingId: row.id, spaceId: row.spaceId), .peek) } label: {
            Text("recordings.openInPeek", bundle: .module)
        }
    }

    var commands: [MacCommand] {
        [
            MacCommand(
                "recordings.record", title: String(localized: "recorder.record", bundle: .module), symbol: "mic",
                isEnabled: center.take == nil, action: record
            ),
            MacCommand(
                "recordings.import", title: String(localized: "recordings.import", bundle: .module),
                symbol: "square.and.arrow.down", isEnabled: center.take == nil
            ) { isImporting = true },
            MacCommand(
                "recordings.refresh", title: String(localized: "recordings.refresh", bundle: .module), menu: .view,
                shortcut: MacShortcut("r")
            ) { store.send(.refresh) }
        ]
    }

    func open(_ id: String) { store.send(.open(recordingId: id)) }

    func record() { center.record(.noEvent, models: models) }

    func importFile(_ url: URL) { center.importFile(url, for: .noEvent, models: models) }
}

// MARK: - Preview
#Preview {
    let models = ScriptedScreenModelFactory()
    models.recordings = {
        ScriptedRecordingsScreenModel(state: RecordingsState(phase: .content, recordings: [.preview]))
    }
    return RecordingsPage(models: models).frame(width: 820, height: 420)
}

// MARK: - Preview state
extension RecordingRow {

    static let preview = RecordingRow(
        id: "r1", name: "Weekly planning", date: "2026-12-21T09:02:00Z", durationSeconds: 2_720, status: .done,
        pairing: .event, eventName: "Weekly planning", shortSummary: "The release moves to January.", processing: false
    )
}
