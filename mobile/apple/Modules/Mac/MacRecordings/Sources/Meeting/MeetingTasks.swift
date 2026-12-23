import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// The tasks of an event: the ones it hosts with a circle to finish each, the ones its transcripts suggest, and a
/// field for a new one.
struct MeetingTasks: View {

    // MARK: - Dependencies
    @ObservedObject var store: MeetingStore

    // MARK: - State
    @State private var draft = MeetingTaskDraft()
    @FocusState private var isTyping: Bool

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            MeetingHeading("meeting.tasks").padding(.bottom, 6)
            VStack(alignment: .leading, spacing: 0) {
                ForEach(store.state.tasks) { MeetingTaskLine(task: $0, send: store.write) }
                ForEach(store.state.suggestions) { MeetingSuggestionLine(suggestion: $0, send: store.write) }
                newTask
            }
            .padding(.horizontal, -8)
            Text(verbatim: note)
                .font(MacTypography.caption)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.top, 8)
        }
    }
}

// MARK: - Subviews
private extension MeetingTasks {

    var newTask: some View {
        HStack(spacing: 9) {
            Image(systemName: "plus")
                .font(.system(size: 12, weight: .medium))
                .foregroundStyle(.tertiary)
                .frame(width: 18)
                .accessibilityHidden(true)
            TextField(text: $draft.text) { Text("meeting.newTask", bundle: .module) }
                .textFieldStyle(.plain)
                .font(.system(size: 13.5))
                .focused($isTyping)
                .onSubmit(add)
                .accessibilityIdentifier(MacRecordingsIdentifiers.newTask)
        }
        .padding(.horizontal, 8)
        .frame(height: MacMetrics.tallRowHeight)
        .contentShape(.rect)
        .onTapGesture { isTyping = true }
    }

    /// Keeps the keyboard, so that one task can follow another. A change that runs would drop the new one, so the
    /// text stays until it is over.
    func add() {
        guard !store.currentState.working, let title = draft.send() else { return }
        store.write(.addTask(title: title))
        isTyping = true
        Task { @MainActor in
            // Every request ends by its time limit.
            while store.currentState.working { try? await Task.sleep(for: .milliseconds(50)) }
            draft.finish(failed: store.currentState.refusedTask != nil)
        }
    }

    var note: String {
        guard let project = store.state.projectName else {
            return String(localized: "meeting.tasks.noteNoProject", bundle: .module)
        }
        return String(format: String(localized: "meeting.tasks.note", bundle: .module), locale: .current, project)
    }
}

/// The title of a new task while it is typed, and the one that is being added.
struct MeetingTaskDraft {

    var text = ""
    private var sent: String?

    /// Empties the field and hands over what to add; nil for an empty title.
    mutating func send() -> String? {
        guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
        sent = text
        text = ""
        return sent
    }

    /// The task was added or refused. A title that was refused comes back, unless another one is typed by now.
    mutating func finish(failed: Bool) {
        if failed, text.isEmpty, let sent { text = sent }
        sent = nil
    }
}

/// One task of the event. The circle finishes it, the line opens its details.
private struct MeetingTaskLine: View {

    // MARK: - Dependencies
    let task: MeetingTaskRow
    let send: (MeetingAction) -> Void

    // MARK: - Body
    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 9) {
            Button { send(.toggleTask(taskId: task.id)) } label: {
                Image(systemName: task.status == .done ? "checkmark.circle.fill" : "circle")
                    .font(.system(size: 16))
                    .foregroundStyle(task.status == .done ? Color.green : Color.secondary)
                    .frame(width: 18)
                    .contentShape(.circle)
            }
            .buttonStyle(.plain)
            .disabled(!canToggle)
            .opacity(canToggle ? 1 : 0.4)
            .macHelp(Text("meeting.task.done", bundle: .module))
            .accessibilityAddTraits(task.status == .done ? .isSelected : [])
            .accessibilityIdentifier(MacRecordingsIdentifiers.taskDonePrefix + task.id)
            Button { send(.openTask(taskId: task.id)) } label: {
                VStack(alignment: .leading, spacing: 1) {
                    Text(verbatim: task.title)
                        .font(.system(size: 13.5))
                        .strikethrough(task.status == .done)
                        .foregroundStyle(task.status == .done ? .secondary : .primary)
                        .fixedSize(horizontal: false, vertical: true)
                    if let status {
                        Text(verbatim: status)
                            .font(MacTypography.caption)
                            .foregroundStyle(task.status == .missed ? Theme.Colors.destructive : Color.secondary)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 6)
        .macRow()
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacRecordingsIdentifiers.taskPrefix + task.id)
    }

    /// A task that was finished elsewhere or moved on is not this event's to change.
    private var canToggle: Bool { !task.busy && task.status != .doneElsewhere && task.status != .moved }

    private var status: String? {
        let detail = task.detail ?? ""
        switch task.status {
        case .open, .done: return nil
        case .missed: return String(localized: "meeting.task.missed", bundle: .module)
        case .doneElsewhere:
            return String(
                format: String(localized: "meeting.task.doneElsewhere", bundle: .module), locale: .current, detail
            )
        case .moved:
            return String(format: String(localized: "meeting.task.moved", bundle: .module), locale: .current, detail)
        }
    }
}

/// An action item of a transcript that can become a task of the event.
private struct MeetingSuggestionLine: View {

    // MARK: - Dependencies
    let suggestion: MeetingSuggestionRow
    let send: (MeetingAction) -> Void

    // MARK: - Body
    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 9) {
            Image(systemName: "sparkles")
                .font(.system(size: 13))
                .foregroundStyle(Theme.Colors.appAccent)
                .frame(width: 18)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 1) {
                Text(verbatim: suggestion.text)
                    .font(.system(size: 13.5))
                    .fixedSize(horizontal: false, vertical: true)
                Text(verbatim: meta).font(MacTypography.caption).foregroundStyle(.secondary)
            }
            Spacer(minLength: 8)
            Button {
                send(.addSuggestion(transcriptId: suggestion.transcriptId, actionItemId: suggestion.actionItemId))
            } label: {
                Text("meeting.suggestion.add", bundle: .module)
            }
            .buttonStyle(TintedButtonStyle(tint: Theme.Colors.appAccent))
            .disabled(suggestion.busy)
            .accessibilityIdentifier(MacRecordingsIdentifiers.suggestionPrefix + suggestion.id)
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 6)
    }

    private var meta: String {
        [
            String(localized: "meeting.suggestion.fromTranscript", bundle: .module),
            suggestion.ownerLabel,
            RecordingFormatting.due(suggestion.due)
        ]
        .compactMap { $0 }
        .joined(separator: " \u{00B7} ")
    }
}
