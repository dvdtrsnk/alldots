import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// The tasks below a task: each is ticked here and opens its own details, and a field under them adds one after the
/// other.
struct SubtasksSection: View {

    // MARK: - Dependencies
    let subtasks: [SubtaskRow]
    let canAdd: Bool
    let mayEdit: Bool
    /// The tenant of the task above them.
    let spaceId: String?
    let send: (ItemDetailsAction) -> Void
    @Environment(\.macNavigator)
    private var navigator

    // MARK: - State
    @State private var title = ""
    @State private var isAdding = false

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            DetailSectionHeader(title: Text("details.subtasks", bundle: .module)) {
                if !subtasks.isEmpty {
                    Text(verbatim: "\(subtasks.count { $0.done || $0.skipped })/\(subtasks.count)")
                        .font(MacTypography.caption.monospacedDigit())
                        .foregroundStyle(.tertiary)
                }
            }
            ForEach(subtasks) { row($0) }
            if canAdd { addRow }
        }
        .padding(.top, 20)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacTasksIdentifiers.subtasks)
    }
}

// MARK: - Subviews
private extension SubtasksSection {

    func row(_ subtask: SubtaskRow) -> some View {
        let isClosed = subtask.done || subtask.skipped
        return HStack(spacing: 5) {
            TaskMark(
                status: TaskMark.Status(done: subtask.done, skipped: subtask.skipped),
                tint: Theme.Colors.appAccent,
                size: 15,
                label: mayEdit
                    ? Text(isClosed ? "details.markOpen" : "details.markDone", bundle: .module)
                    : Text(verbatim: subtask.title),
                identifier: MacTasksIdentifiers.subtaskCheckPrefix + subtask.id,
                toggle: { send(.toggleSubtask(taskId: subtask.id)) },
                skip: nil,
                isReadOnly: !mayEdit
            )
            Button {
                navigator.follow(.item(kind: .task, id: subtask.id, spaceId: spaceId), plain: .current)
            } label: {
                HStack(spacing: 8) {
                    Text(verbatim: subtask.title)
                        .foregroundStyle(isClosed ? Color.secondary : Color.primary)
                        .lineLimit(2)
                    Spacer(minLength: 0)
                    if let day = subtask.date {
                        Text(verbatim: WorkFormatting.dayLabel(day, today: IsoDay.today()))
                            .font(MacTypography.caption)
                            .foregroundStyle(.tertiary)
                    }
                }
                .frame(minHeight: 28)
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier(MacTasksIdentifiers.subtaskPrefix + subtask.id)
        }
        .font(MacTypography.body)
        .padding(.leading, 20 * CGFloat(subtask.depth))
        .padding(.trailing, 8)
        .macRow()
        .sempDraggable(SempTarget(kind: .task, title: subtask.title, itemId: subtask.id, spaceId: spaceId))
    }

    var addRow: some View {
        HStack(spacing: 5) {
            Image(systemName: "plus")
                .font(.system(size: 11, weight: .medium))
                .foregroundStyle(.tertiary)
                .frame(width: 23, height: 23)
                .accessibilityHidden(true)
            WritingField(
                text: $title,
                placeholder: String(localized: "details.subtasks.add", bundle: .module),
                isFocused: $isAdding,
                keys: .init(
                    onReturn: { add() },
                    onEscape: {
                        title = ""
                        isAdding = false
                    }
                ),
                identifier: MacTasksIdentifiers.subtaskAdd
            )
        }
        .frame(minHeight: 28)
        .contentShape(.rect)
        .onTapGesture { isAdding = true }
        .onChange(of: isAdding) { _, adding in if !adding { add() } }
        .macSavesOnLeaving { add() }
    }

    /// Adds what is typed and leaves the field ready for the next one.
    func add() {
        let text = title.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        title = ""
        send(.addSubtask(text))
    }
}
