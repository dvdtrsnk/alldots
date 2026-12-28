import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// What Semp wrote about a recording: its title and when it was made, the event, project, company and people it
/// belongs to, the summary with the decisions, and the action items.
struct TranscriptNotes: View {

    // MARK: - Dependencies
    @ObservedObject var store: TranscriptStore
    let spaceId: String?
    @Binding var isPickerOnScreen: Bool
    @Environment(\.macNavigator)
    private var navigator
    @Environment(\.macTextScale)
    private var textScale
    @Environment(\.macPagePlacement)
    private var placement

    // MARK: - Body
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 26) {
                header
                context
                if state.summary != nil || !state.decisions.isEmpty { summary }
                if !state.actionItems.isEmpty { actionItems }
            }
            .frame(maxWidth: MacMetrics.readingWidth, alignment: .leading)
            .padding(.horizontal, 32)
            .padding(.vertical, 20)
            .frame(maxWidth: .infinity)
        }
        .macEdgeOnceScrolled()
    }
}

// MARK: - Subviews
private extension TranscriptNotes {

    var state: TranscriptState { store.state }

    var header: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(verbatim: state.title)
                .font(placement == .tab ? MacTypography.pageTitle : MacTypography.panelTitle)
                .fixedSize(horizontal: false, vertical: true)
            Text(verbatim: meta).font(MacTypography.body).foregroundStyle(.secondary)
        }
        .textSelection(.enabled)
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

    var context: some View {
        VStack(alignment: .leading, spacing: 2) {
            if state.eventId != nil {
                PropertyRow(symbol: "calendar", title: Text("transcript.context.event", bundle: .module)) {
                    PropertyLink(text: eventName) { store.send(.openEvent) }
                        .accessibilityIdentifier(MacRecordingsIdentifiers.event)
                }
            }
            projectRow
            row("building.2", "transcript.context.company", state.company.map { [$0] } ?? [], "companies")
            row("person.2", "transcript.context.people", state.people, "people")
            if state.eventId != nil {
                Text("transcript.context.note", bundle: .module)
                    .font(MacTypography.caption)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.top, 6)
            }
        }
    }

    var eventName: String {
        state.eventName.flatMap { $0.isEmpty ? nil : $0 }
            ?? String(localized: "transcript.context.untitledEvent", bundle: .module)
    }

    func row(
        _ symbol: String,
        _ title: LocalizedStringKey,
        _ items: [TranscriptContextItem],
        _ databaseKey: String
    ) -> some View {
        PropertyRow(symbol: symbol, title: Text(title, bundle: .module)) {
            if items.isEmpty {
                Text("transcript.context.none", bundle: .module).foregroundStyle(.tertiary).padding(.leading, 6)
            }
            ForEach(items) { item in link(item, databaseKey) }
        }
    }

    func link(_ item: TranscriptContextItem, _ databaseKey: String) -> some View {
        PropertyLink(text: item.name, isInherited: item.inherited) {
            navigator.follow(.item(id: item.id, databaseKey: databaseKey, spaceId: spaceId))
        }
    }

    var projectRow: some View {
        PropertyRow(symbol: "folder", title: Text("transcript.context.project", bundle: .module)) {
            if let project = state.project {
                // The quiet button keeps 8 beside its name, and the mark stands 4 behind it.
                HStack(spacing: -4) {
                    link(project, "projects")
                    if project.isShared { SharedProjectMark().fixedSize() }
                }
                .accessibilityElement(children: .combine)
                .accessibilityLabel(Text(verbatim: project.spokenName))
            } else {
                Text("transcript.context.none", bundle: .module).foregroundStyle(.tertiary).padding(.leading, 6)
            }
            if state.canSetProject { projectButton }
        }
    }

    var projectButton: some View {
        Button { store.write(.project(.openPicker)) } label: { Image(systemName: "chevron.up.chevron.down") }
            .macButton(.icon)
            .macHelp(Text("transcript.project.change", bundle: .module))
            .accessibilityIdentifier(MacRecordingsIdentifiers.project)
            .macPopover(isPresented: isPickerShown, width: 340) {
                if let picker = state.picker {
                    TranscriptProjectList(
                        picker: picker, currentId: state.project?.id, send: { store.write(.project($0)) }
                    )
                    .onDisappear { isPickerOnScreen = false }
                }
            }
            .onChange(of: state.picker != nil) { _, isOpen in if isOpen { isPickerOnScreen = true } }
    }

    var isPickerShown: Binding<Bool> {
        Binding(
            get: { state.picker != nil },
            set: { if !$0, store.currentState.picker != nil { store.write(.project(.closePicker)) } }
        )
    }

    var summary: some View {
        VStack(alignment: .leading, spacing: 10) {
            heading("transcript.summary")
            if let summary = state.summary {
                Text(verbatim: summary).lineSpacing(3).fixedSize(horizontal: false, vertical: true)
            }
            ForEach(Array(state.decisions.enumerated()), id: \.offset) { _, decision in
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Image(systemName: "checkmark.seal")
                        .foregroundStyle(Theme.Colors.appAccent)
                        .accessibilityHidden(true)
                    Text(verbatim: decision).fixedSize(horizontal: false, vertical: true)
                }
                .padding(.top, 2)
            }
        }
        .font(MacTypography.reading(scale: textScale))
        .textSelection(.enabled)
    }

    var actionItems: some View {
        VStack(alignment: .leading, spacing: 4) {
            heading("transcript.actions").padding(.bottom, 4)
            ForEach(state.actionItems) { item in
                TranscriptActionLine(item: item, readOnly: state.readOnly, send: store.write)
                if item.id != state.actionItems.last?.id { Divider() }
            }
            Text("transcript.actions.note", bundle: .module)
                .font(MacTypography.caption)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.top, 6)
        }
    }

    func heading(_ key: LocalizedStringKey) -> some View {
        Text(key, bundle: .module).font(MacTypography.sectionTitle).accessibilityAddTraits(.isHeader)
    }
}

/// One action item with its one button: it makes a task of mine, or follows someone else's, and takes that back.
private struct TranscriptActionLine: View {

    // MARK: - Dependencies
    let item: TranscriptActionRow
    let readOnly: Bool
    let send: (TranscriptAction) -> Void

    // MARK: - Body
    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: item.text).fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
                if let meta {
                    Text(verbatim: meta).font(MacTypography.caption).foregroundStyle(.secondary)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .opacity(item.state == .dismissed ? 0.5 : 1)
            if !readOnly { action }
        }
        .font(MacTypography.body)
        .padding(.vertical, 6)
    }
}

// MARK: - Action
private extension TranscriptActionLine {

    var action: some View {
        Button(action: act) {
            HStack(spacing: 4) {
                if isDone { Image(systemName: "checkmark").imageScale(.small) }
                Text(label, bundle: .module)
            }
        }
        .macButton(.second(tint: isDone ? .green : Theme.Colors.appAccent))
        .disabled(item.busy || item.state == .dismissed)
        .help(isDone ? Text("transcript.action.undo", bundle: .module) : Text(label, bundle: .module))
        .accessibilityIdentifier(MacRecordingsIdentifiers.actionPrefix + String(item.id))
    }

    var isDone: Bool { item.state == .added || item.state == .noted }

    var meta: String? {
        let parts = [item.ownerLabel, RecordingFormatting.due(item.due)].compactMap { $0 }
        return parts.isEmpty ? nil : parts.joined(separator: " \u{00B7} ")
    }

    var label: LocalizedStringKey {
        switch item.state {
        case .added: "transcript.action.added"
        case .noted: "transcript.action.noted"
        case .open, .dismissed: item.isMine ? "transcript.action.addTask" : "transcript.action.follow"
        }
    }

    func act() {
        if isDone { return send(.undo(itemId: item.id)) }
        send(item.isMine ? .addTask(itemId: item.id) : .follow(itemId: item.id))
    }
}
