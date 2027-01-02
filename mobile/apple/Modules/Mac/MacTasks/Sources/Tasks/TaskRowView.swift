import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// One task of a list on one line: its mark, its title, and at the trailing edge how it repeats, its project, when it
/// is and whether it is important. Its note and the tasks it is a subtask of stand under the title; in a narrow list
/// all of it does. The day and the project are buttons, which show for a task without them under the pointer.
struct TaskRowView: View {

    // MARK: - Action
    /// What a click in the row asks of the list.
    enum Action {

        case toggle, skip, pickDate, pickProject, toggleFlag
    }

    // MARK: - Dependencies
    let row: TaskRow
    let section: TaskSectionKind
    let isSelected: Bool
    let isNarrow: Bool
    /// A task that was just created, lit for a moment.
    let isFresh: Bool
    let act: (Action) -> Void

    // MARK: - State
    @State private var isHovering = false

    // MARK: - Body
    var body: some View {
        HStack(alignment: .top, spacing: 6) {
            mark
            VStack(alignment: .leading, spacing: 2) {
                title
                if let detail { detail }
                if isNarrow, hasMetadata { metadata }
            }
            .padding(.vertical, 6)
            .frame(minWidth: isNarrow ? nil : Self.titleWidth, maxWidth: .infinity, alignment: .leading)
            // Its short words are read whole before the title spreads out, which may take more lines.
            if !isNarrow { metadata.frame(height: Self.height).layoutPriority(1) }
            assignees
            flag.frame(height: Self.height)
        }
        .padding(.leading, 6 + Self.indentWidth * CGFloat(row.depth))
        .padding(.trailing, 6)
        .frame(minHeight: Self.height)
        .background(
            Theme.Colors.appAccent.opacity(isFresh ? 0.14 : 0),
            in: .rect(cornerRadius: MacMetrics.Radius.row)
        )
        .macRow(isSelected: isSelected)
        .onHover { isHovering = $0 }
        .accessibilityElement(children: .contain)
        .accessibilityLabel(Text(verbatim: row.title))
        .accessibilityAddTraits(isSelected ? .isSelected : [])
        .accessibilityIdentifier(MacTasksIdentifiers.rowPrefix + row.id)
    }

    /// The height of a row with nothing under its title.
    static let height: CGFloat = 32
    /// What the title keeps beside the project and the date.
    private static let titleWidth: CGFloat = 160
    /// How far a subtask moves in per level: its mark stands under its parent's title.
    static let indentWidth: CGFloat = 31
}

// MARK: - Subviews
private extension TaskRowView {

    @ViewBuilder var mark: some View {
        let ring = TaskMark(
            status: TaskMark.Status(done: row.done, skipped: row.skipped, missed: row.missed),
            tint: Color(macHex: row.projectColor) ?? Theme.Colors.appAccent,
            label: Text(verbatim: row.mayChange ? markLabel : row.title),
            identifier: MacTasksIdentifiers.checkPrefix + row.id,
            toggle: { act(.toggle) },
            skip: { act(.skip) },
            isReadOnly: !row.mayChange
        )
        .frame(height: Self.height)
        if row.mayChange {
            ring.accessibilityAction(named: Text("tasks.row.skip", bundle: .module)) { act(.skip) }
        } else {
            ring
        }
    }

    @ViewBuilder var assignees: some View {
        if !row.assignees.isEmpty {
            let names = row.assignees.map(MemberWords.label)
            PersonInitials(names: names)
                .fixedSize()
                .frame(height: Self.height)
                .accessibilityLabel(Text(verbatim: String(
                    format: String(localized: "tasks.row.assignedTo", bundle: .module),
                    locale: .current,
                    names.formatted(.list(type: .and))
                )))
                .accessibilityIdentifier(MacTasksIdentifiers.assigneesPrefix + row.id)
        }
    }

    var title: some View {
        Text(verbatim: row.title)
            .font(MacTypography.body)
            .foregroundStyle(isClosed ? Color.secondary : Color.primary)
            .strikethrough(row.skipped, color: .secondary)
            .lineLimit(3)
            .frame(minHeight: 20)
    }

    /// The tasks above a subtask that is not shown under its parent, then the first line of the note.
    var detail: Text? {
        let trail = row.parentTrail.isEmpty ? nil : "↳ " + row.parentTrail.joined(separator: " › ")
        let parts = [trail, Self.note(of: row)].compactMap { $0 }
        guard !parts.isEmpty else { return nil }
        return Text(verbatim: parts.joined(separator: "  ·  "))
            .font(MacTypography.caption)
            .foregroundStyle(.secondary)
    }

    var metadata: some View {
        HStack(spacing: isNarrow ? 8 : 2) {
            repeats
            project
            when
        }
        .font(MacTypography.caption)
    }

    @ViewBuilder var repeats: some View {
        let words = WorkFormatting.repeatText(for: row)
        if !words.isEmpty || row.habit {
            HStack(spacing: 3) {
                if row.habit {
                    Image(systemName: "flame.fill")
                        .font(.system(size: 10))
                        .accessibilityLabel(Text("tasks.row.habit", bundle: .module))
                }
                if !words.isEmpty { Text(verbatim: words).lineLimit(1).widthCapped(150) }
            }
            .foregroundStyle(.secondary)
            .padding(.horizontal, isNarrow ? 0 : 6)
            .help(words)
            .accessibilityElement(children: .combine)
        }
    }

    @ViewBuilder var project: some View {
        if let name = row.projectTitle {
            property(
                .pickProject,
                help: ProjectName.spoken(projectHelp(name), isShared: row.projectShared),
                identifier: MacTasksIdentifiers.rowProjectPrefix
            ) {
                HStack(spacing: 5) {
                    ProjectDot(color: row.projectColor)
                    ProjectName(name: name, isShared: row.projectShared, cap: 150)
                }
                .foregroundStyle(.secondary)
            }
        } else if !isNarrow, row.mayChange {
            ghost("folder", .pickProject, "tasks.editor.project", MacTasksIdentifiers.rowProjectPrefix)
        }
    }

    @ViewBuilder var when: some View {
        Group {
            if !whenText.isEmpty {
                property(.pickDate, help: whenText, identifier: MacTasksIdentifiers.rowDatePrefix) {
                    Text(verbatim: whenText).lineLimit(1).monospacedDigit().foregroundStyle(whenStyle)
                }
            } else if !isNarrow, row.mayChange {
                ghost("calendar", .pickDate, "tasks.editor.date", MacTasksIdentifiers.rowDatePrefix)
            }
        }
        // A column of its own, so that the projects in front of it end on one line.
        .frame(minWidth: isNarrow ? 0 : 88, alignment: .trailing)
    }

    @ViewBuilder var flag: some View {
        if row.mayChange {
            flagButton
        } else {
            Image(systemName: "flag.fill")
                .font(.system(size: 11))
                .foregroundStyle(.orange)
                .opacity(row.flagged ? 1 : 0)
                .frame(width: 22, height: 22)
                .accessibilityLabel(Text("tasks.editor.flag", bundle: .module))
                .accessibilityHidden(!row.flagged)
                .accessibilityIdentifier(MacTasksIdentifiers.rowFlagPrefix + row.id)
        }
    }

    var flagButton: some View {
        Button { act(.toggleFlag) } label: {
            Image(systemName: row.flagged ? "flag.fill" : "flag")
                .font(.system(size: 11))
                .foregroundStyle(row.flagged ? Color.orange : .secondary)
                .opacity(showsFlag ? 1 : 0)
                .frame(width: 22, height: 22)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .macHelp(Text(row.flagged ? "tasks.row.unflag" : "tasks.row.flag", bundle: .module))
        .accessibilityIdentifier(MacTasksIdentifiers.rowFlagPrefix + row.id)
    }
}

// MARK: - Properties
private extension TaskRowView {

    /// A value of the row that a click changes; of a task the person only reads it is only shown.
    @ViewBuilder
    func property(
        _ action: Action,
        help: String,
        identifier: String,
        @ViewBuilder label: () -> some View
    ) -> some View {
        let value = label()
            .padding(.horizontal, isNarrow ? 0 : 6)
            .frame(minHeight: isNarrow ? 16 : 22)
        Group {
            if row.mayChange {
                Button { act(action) } label: { value.macRow() }.buttonStyle(.plain)
            } else {
                value.accessibilityElement(children: .ignore)
            }
        }
        .help(help)
        .accessibilityLabel(Text(verbatim: help))
        .accessibilityIdentifier(identifier + row.id)
    }

    /// The symbol of a property the task does not have, there to set it while the pointer is over the row. Its place is
    /// always kept, so nothing moves when it shows.
    func ghost(_ symbol: String, _ action: Action, _ label: LocalizedStringKey, _ identifier: String) -> some View {
        Button { act(action) } label: {
            Image(systemName: symbol)
                .font(.system(size: 11))
                .foregroundStyle(.secondary)
                .frame(width: 22, height: 22)
                .macRow()
        }
        .buttonStyle(.plain)
        .opacity(isHovering ? 1 : 0)
        .macHelp(Text(label, bundle: .module))
        .accessibilityIdentifier(identifier + row.id)
    }
}

// MARK: - Words
extension TaskRowView {

    /// The first line of the words of the task's note; `nil` when there is nothing to read.
    static func note(of row: TaskRow) -> String? {
        row.notesText.split(whereSeparator: \.isNewline).first.map(String.init)
    }
}

// MARK: - State
private extension TaskRowView {

    /// Done, or one the person decided not to do: a task that is no longer open.
    var isClosed: Bool { row.done || row.skipped }

    var showsFlag: Bool { row.flagged || isHovering }

    var hasMetadata: Bool {
        row.projectTitle != nil || !whenText.isEmpty || row.repeats != .never || row.habit
    }

    var whenText: String { WorkFormatting.whenText(for: row, in: section, today: IsoDay.today()) }

    var whenStyle: Color {
        if isClosed { return .secondary }
        if row.overdue { return Theme.Colors.destructive }
        return row.missed ? .orange : .secondary
    }

    var markLabel: String {
        let key: String.LocalizationValue = isClosed ? "tasks.row.markOpen" : "tasks.row.markDone"
        return String(format: String(localized: key, bundle: .module), locale: .current, row.title)
    }

    func projectHelp(_ project: String) -> String {
        let key: String.LocalizationValue = row.fromSubproject ? "tasks.row.fromSubproject" : "tasks.row.inProject"
        return String(format: String(localized: key, bundle: .module), locale: .current, project)
    }
}
