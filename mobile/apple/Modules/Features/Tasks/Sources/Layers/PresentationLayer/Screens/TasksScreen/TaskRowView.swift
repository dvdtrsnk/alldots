import CoreKit
import DesignSystem
import SwiftUI

/// One task of a list as Reminders draws it: a thin circle that ticks it off, its title, its notes and a line with
/// when it is, the tasks it is a subtask of, the project it is in and how it repeats, with a small flame in front of
/// it when the task is a habit. A subtask shown under its parent
/// is indented so that its circle stands under the parent's title. A tap on the text opens the task's card.
struct TaskRowView: View {

    // MARK: - Dependencies
    let row: TaskRow
    let whenText: String
    let repeatText: String
    let toggle: () -> Void
    let skip: () -> Void
    let beginEdit: () -> Void
    @Environment(\.spaceControls)
    private var controls

    // MARK: - Body
    var body: some View {
        HStack(alignment: .top, spacing: Theme.Spacing.small + 4) {
            checkbox
            VStack(alignment: .leading, spacing: 2) {
                Text(row.title)
                    .foregroundStyle(isClosed ? Theme.Colors.secondaryText : Color.primary)
                if !row.notes.isEmpty {
                    Text(row.notes).font(.subheadline).foregroundStyle(Theme.Colors.secondaryText).lineLimit(2)
                }
                detailLine
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .contentShape(Rectangle())
            .onTapGesture(perform: beginEdit)
            if row.flagged {
                Image(systemName: "flag.fill").foregroundStyle(.orange).accessibilityLabel(flagLabel)
            }
        }
        .padding(.leading, Self.indentWidth * CGFloat(row.depth))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(TasksIdentifiers.rowPrefix + row.id)
        .sempDropTarget(SempTarget(kind: .task, title: row.title, meta: dropMeta, itemId: row.id))
    }
}

// MARK: - Subviews
private extension TaskRowView {

    var checkbox: some View {
        TaskMarkButton(onToggle: toggle, onSkip: skip) {
            Image(systemName: markSymbol)
                .font(.system(size: 26, weight: .thin))
                .foregroundStyle(markStyle)
                .contentTransition(.symbolEffect(.replace))
                .frame(width: 28, height: 28)
        }
        .disabled(!controls.canEdit)
        .accessibilityLabel(checkLabel)
        .accessibilityAddTraits(isClosed ? .isSelected : [])
        .accessibilityAction(named: Text("tasks.row.skip", bundle: .module), skip)
        .accessibilityIdentifier(TasksIdentifiers.checkPrefix + row.id)
    }

    /// When the task is, the tasks it is a subtask of, the project it is in and how it repeats; nothing for a task
    /// with none of them.
    @ViewBuilder var detailLine: some View {
        let hasRepeat = (!repeatText.isEmpty || (row.habit && controls.offersHabits)) && controls.offersRecurrence
        if !whenText.isEmpty || hasRepeat || row.projectTitle != nil || !row.parentTrail.isEmpty {
            HStack(spacing: 6) {
                if !whenText.isEmpty { Text(whenText).font(.subheadline).foregroundStyle(metaStyle) }
                if !row.parentTrail.isEmpty { parentTrail }
                if let project = row.projectTitle {
                    ProjectLabel(name: project, color: row.projectColor)
                        .accessibilityLabel(Text(projectLabel(project)))
                        .accessibilityIdentifier(TasksIdentifiers.projectLabelPrefix + row.id)
                }
                if hasRepeat { repeatLabel }
            }
        }
    }

    /// How the task repeats, led by a small flame for a habit: quiet, in the colour of the rest of the line.
    var repeatLabel: some View {
        HStack(spacing: 3) {
            if row.habit {
                Image(systemName: "flame.fill")
                    .font(.caption)
                    .accessibilityLabel(Text("tasks.row.habit", bundle: .module))
                    .accessibilityIdentifier(TasksIdentifiers.habitPrefix + row.id)
            }
            if !repeatText.isEmpty { Text(repeatText).font(.subheadline) }
        }
        .foregroundStyle(metaStyle)
    }
}

// MARK: - Parent trail
private extension TaskRowView {

    /// The tasks above a subtask that is not shown under its parent: `↳ Parent › Child`.
    var parentTrail: some View {
        HStack(spacing: 4) {
            Image(systemName: "arrow.turn.down.right")
            Text(trailText).lineLimit(1)
        }
        .accessibilityElement(children: .ignore)
        .font(.subheadline)
        .foregroundStyle(Theme.Colors.secondaryText)
        .accessibilityLabel(Text(subtaskLabel))
        .accessibilityIdentifier(TasksIdentifiers.parentTrailPrefix + row.id)
    }

    var trailText: String { row.parentTrail.joined(separator: " › ") }

    var subtaskLabel: String {
        String(format: String(localized: "tasks.row.subtaskOf", bundle: .module), locale: .current, trailText)
    }
}

// MARK: - Layout
extension TaskRowView {

    /// How far a subtask moves in per level: the width of the check mark and the space after it.
    static let indentWidth: CGFloat = 28 + Theme.Spacing.small + 4
}

// MARK: - State
private extension TaskRowView {

    var dropMeta: String? {
        let parts = [whenText, row.parentTrail.joined(separator: " › "), row.projectTitle ?? "", repeatText]
        let text = parts.filter { !$0.isEmpty }.joined(separator: " · ")
        return text.isEmpty ? nil : text
    }

    var metaStyle: Color {
        if isClosed { return Theme.Colors.secondaryText }
        if row.overdue { return Theme.Colors.destructive }
        return row.missed ? Color.orange : Theme.Colors.secondaryText
    }

    /// Done, or one the person decided not to do: a task that is no longer open.
    var isClosed: Bool { row.done || row.skipped }

    /// A filled circle for a done task, a cross for a skipped one.
    var markSymbol: String {
        if row.skipped { return "xmark.circle" }
        return row.done ? "circle.inset.filled" : "circle"
    }

    var markStyle: Color {
        guard isClosed else { return Theme.Colors.secondaryText }
        return Color(hex: row.projectColor) ?? Theme.Colors.accent
    }

    var checkLabel: String {
        let key: String.LocalizationValue = isClosed ? "tasks.row.markOpen" : "tasks.row.markDone"
        return String(format: String(localized: key, bundle: .module), locale: .current, row.title)
    }

    func projectLabel(_ project: String) -> String {
        let key: String.LocalizationValue = row.fromSubproject ? "tasks.row.fromSubproject" : "tasks.row.inProject"
        return String(format: String(localized: key, bundle: .module), locale: .current, project)
    }

    var flagLabel: String {
        String(localized: "tasks.row.flagged", bundle: .module)
    }
}
