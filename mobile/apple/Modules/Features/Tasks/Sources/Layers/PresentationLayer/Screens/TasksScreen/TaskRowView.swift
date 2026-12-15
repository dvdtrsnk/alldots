import CoreKit
import DesignSystem
import SwiftUI

/// One task of a list: its checkbox, its title (tap to rename in place), the line under it, the chip with the name of
/// the subproject it comes from and, while it is renamed, a button for Podrobnosti.
struct TaskRowView: View {

    // MARK: - Dependencies
    let row: TaskRow
    let meta: String
    let editing: Bool
    @Binding var draft: String
    var focus: FocusState<TasksScreen.Focus?>.Binding
    let toggle: () -> Void
    let skip: () -> Void
    let beginEdit: () -> Void
    let commit: () -> Void
    let openDetails: () -> Void

    // MARK: - Body
    var body: some View {
        HStack(alignment: .top, spacing: Theme.Spacing.small) {
            checkbox
            VStack(alignment: .leading, spacing: 2) {
                title
                if !meta.isEmpty { metaText.font(.subheadline) }
                subprojectChip
            }
            Spacer(minLength: 0)
            if row.flagged {
                Image(systemName: "flag.fill").foregroundStyle(.orange).accessibilityLabel(flagLabel)
            }
            if editing { detailsButton }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(TasksIdentifiers.rowPrefix + row.id)
        .dropTarget(SempTarget(kind: .task, title: row.title, meta: meta.isEmpty ? nil : meta, itemId: row.id))
    }
}

// MARK: - Subviews
private extension TaskRowView {

    var checkbox: some View {
        TaskMarkButton(onToggle: toggle, onSkip: skip) {
            Image(systemName: markSymbol)
                .font(.title2)
                .foregroundStyle(isClosed ? Theme.Colors.accent : Theme.Colors.secondaryText)
        }
        .accessibilityLabel(checkLabel)
        .accessibilityAddTraits(isClosed ? .isSelected : [])
        .accessibilityAction(named: Text("tasks.row.skip", bundle: .module), skip)
        .accessibilityIdentifier(TasksIdentifiers.checkPrefix + row.id)
    }

    @ViewBuilder var title: some View {
        if editing {
            TextField(text: $draft) { Text("tasks.row.title", bundle: .module) }
                .focused(focus, equals: .row(row.id))
                .submitLabel(.done)
                .onSubmit(commit)
                .onChange(of: focus.wrappedValue) { _, new in
                    if new != .row(row.id) { commit() }
                }
        } else {
            Text(row.title)
                .strikethrough(isClosed)
                .foregroundStyle(isClosed ? Theme.Colors.secondaryText : Color.primary)
                .contentShape(Rectangle())
                .onTapGesture(perform: beginEdit)
        }
    }

    /// The name of the subproject a task of the project's list comes from, in the subproject's color.
    @ViewBuilder var subprojectChip: some View {
        if row.fromSubproject, let project = row.projectTitle {
            SubprojectChip(name: project, tint: Color(hex: row.projectColor) ?? Theme.Colors.accent)
                .accessibilityLabel(Text(subprojectLabel(project)))
                .accessibilityIdentifier(TasksIdentifiers.subprojectChipPrefix + row.id)
        }
    }

    func subprojectLabel(_ project: String) -> String {
        String(format: String(localized: "tasks.row.fromSubproject", bundle: .module), locale: .current, project)
    }

    var detailsButton: some View {
        Button(action: openDetails) { Image(systemName: "ellipsis.circle") }
            .buttonStyle(.borderless)
            .accessibilityLabel(detailsLabel)
            .accessibilityIdentifier(TasksIdentifiers.detailsPrefix + row.id)
    }

    /// The line under the title, with the project's name in the project's color when it has one.
    var metaText: Text {
        guard let title = row.projectTitle, let color = Color(hex: row.projectColor),
              let range = meta.range(of: title) else {
            return Text(meta).foregroundStyle(metaStyle)
        }
        return Text(String(meta[..<range.lowerBound])).foregroundStyle(metaStyle)
            + Text(title).foregroundStyle(color)
            + Text(String(meta[range.upperBound...])).foregroundStyle(metaStyle)
    }

    var metaStyle: Color {
        if isClosed { return Theme.Colors.secondaryText }
        if row.overdue { return Theme.Colors.destructive }
        return row.missed ? Color.orange : Theme.Colors.secondaryText
    }

    /// Done, or one the person decided not to do: a task that is no longer open.
    var isClosed: Bool { row.done || row.skipped }

    /// A check for a done task, a cross for a skipped one.
    var markSymbol: String {
        if row.skipped { return "xmark.circle.fill" }
        return row.done ? "checkmark.circle.fill" : "circle"
    }

    var checkLabel: String {
        let key: String.LocalizationValue = isClosed ? "tasks.row.markOpen" : "tasks.row.markDone"
        return String(format: String(localized: key, bundle: .module), locale: .current, row.title)
    }

    var detailsLabel: String {
        String(format: String(localized: "tasks.row.details", bundle: .module), locale: .current, row.title)
    }

    var flagLabel: String {
        String(localized: "tasks.row.flagged", bundle: .module)
    }
}
