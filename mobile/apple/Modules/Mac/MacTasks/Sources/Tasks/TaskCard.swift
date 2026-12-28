import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// The card a task is written in, for a new one and for one edited in the list: its title, its note, its date and
/// time, its project and whether it is important. Return in the title ends it, ⌘Return opens the task's details.
struct TaskCard: View {

    // MARK: - Field
    enum Field: Hashable {

        case title, notes
    }

    // MARK: - Dependencies
    @Binding var draft: TaskDraft
    /// A new task has a dashed ring and a button that adds it.
    let isNew: Bool
    /// Whether the card draws its own surface; in a panel the panel is the card.
    var hasSurface = true
    /// A repeating task keeps a day.
    var allowsNoDate = true
    let projects: [TaskFilterOption]
    /// The task the card was opened on; `nil` for a new one.
    let row: TaskRow?
    /// The signed-in person, whom a new task of a shared project is assigned to.
    let me: String?
    let models: any ScreenModelFactory
    @Binding var focus: Field?
    let submit: () -> Void
    /// Escape ends the card: in the list what was written is kept, the panel of a new task closes without it.
    let finish: () -> Void
    let openDetails: () -> Void

    // MARK: - State
    @State private var picksDate = false
    @State private var picksProject = false
    @State private var picksAssignees = false

    // MARK: - Body
    var body: some View {
        HStack(alignment: .top, spacing: 8) {
            ring
            VStack(alignment: .leading, spacing: 6) {
                titleField
                notesField
                properties.padding(.top, 4)
            }
        }
        .padding(.leading, 8)
        .padding([.vertical, .trailing], 10)
        .background { if hasSurface { Color.clear.macCard() } }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacTasksIdentifiers.card)
    }
}

// MARK: - Subviews
private extension TaskCard {

    var ring: some View {
        Circle()
            .strokeBorder(Color.secondary, style: StrokeStyle(lineWidth: 1.25, dash: isNew ? [2, 2.5] : []))
            .frame(width: 17, height: 17)
            .padding(4)
            .accessibilityHidden(true)
    }

    var titleField: some View {
        WritingField(
            text: $draft.title,
            placeholder: String(localized: isNew ? "tasks.add" : "tasks.row.title", bundle: .module),
            isFocused: focused(.title),
            keys: .init(
                onReturn: submit,
                onCommandReturn: openDetails,
                onEscape: finish,
                onTab: { back in
                    guard !back else { return false }
                    focus = .notes
                    return true
                }
            ),
            identifier: MacTasksIdentifiers.cardTitle
        )
        .padding(.top, 4)
    }

    var notesField: some View {
        WritingField(
            text: $draft.notes,
            placeholder: String(localized: "tasks.editor.notes", bundle: .module),
            style: .init(size: 12, color: MacColors.secondaryText, isProse: true),
            isFocused: focused(.notes),
            keys: .init(
                onCommandReturn: openDetails,
                onEscape: finish,
                onTab: { _ in
                    focus = .title
                    return true
                }
            ),
            identifier: MacTasksIdentifiers.cardNotes
        )
    }

    var properties: some View {
        HStack(spacing: 6) {
            dateButton
            projectButton
            if let spaceId = assigneeSpace { assigneesButton(spaceId) }
            CardProperty(
                symbol: draft.flagged ? "flag.fill" : "flag",
                title: nil,
                tint: draft.flagged ? .orange : nil,
                label: Text("tasks.editor.flag", bundle: .module),
                identifier: MacTasksIdentifiers.cardFlag
            ) { draft.flagged.toggle() }
            .accessibilityAddTraits(draft.flagged ? .isSelected : [])
            Spacer(minLength: 8)
            Button(action: openDetails) { Image(systemName: "info.circle") }
                .macButton(.icon)
                .disabled(isNew && draft.isBlank)
                .macHelp(Text("tasks.editor.details", bundle: .module))
                .accessibilityIdentifier(MacTasksIdentifiers.cardDetails)
            Button(action: submit) {
                Text(isNew ? "tasks.editor.add" : "tasks.editor.done", bundle: .module)
            }
            .macButton(.primary)
            .disabled(draft.isBlank)
            .accessibilityIdentifier(MacTasksIdentifiers.cardSubmit)
        }
    }

    var dateButton: some View {
        CardProperty(
            symbol: "calendar",
            title: dateTitle,
            tint: draft.date == nil ? nil : Theme.Colors.appAccent,
            label: Text("tasks.editor.date", bundle: .module),
            identifier: MacTasksIdentifiers.cardDate
        ) { picksDate = true }
        .macPopover(isPresented: $picksDate, width: 250) {
            ScheduleEditor(
                schedule: TaskSchedule(date: draft.date, timeFrom: draft.timeFrom, timeTo: draft.timeTo),
                allowsNoDate: allowsNoDate,
                hasEnd: !isNew,
                change: { new in
                    draft.setDate(new.date)
                    draft.setTime(new.timeFrom)
                    draft.timeTo = new.timeTo
                },
                close: {
                    picksDate = false
                    focus = .title
                }
            )
        }
    }

    var projectButton: some View {
        let chosen = projects.first { $0.id == draft.projectId }
        return CardProperty(
            symbol: "folder",
            title: chosen?.title,
            isShared: chosen?.isShared ?? false,
            tint: chosen.map { Color(macHex: $0.color) ?? .secondary },
            label: Text("tasks.editor.project", bundle: .module),
            identifier: MacTasksIdentifiers.cardProject
        ) { picksProject = true }
        .macPopover(isPresented: $picksProject, width: 340) {
            LocalProjectPicker(
                none: ProjectChoice(nil, title: String(localized: "tasks.editor.project.none", bundle: .module)),
                projects: projects.map { ProjectChoice($0) },
                isPicked: { $0 == draft.projectId },
                pick: { id in
                    pick(project: id)
                    picksProject = false
                    focus = .title
                }
            )
        }
    }
}

// MARK: - Assignees
private extension TaskCard {

    func pick(project id: String?) {
        let from = tenant(of: draft.projectId) ?? (draft.projectId == row?.projectId ? row?.spaceId : nil)
        draft.setProject(id, from: from, to: tenant(of: id))
    }

    func tenant(of projectId: String?) -> String? {
        projects.first { $0.id == projectId }?.spaceId
    }

    /// The tenant whose people the task can be assigned to; `nil` where it has no such property.
    var assigneeSpace: String? {
        let spaceId = tenant(of: draft.projectId)
        guard let row else { return spaceId }
        return row.canAssign && spaceId == row.spaceId ? spaceId : nil
    }

    func assigneesButton(_ spaceId: String) -> some View {
        CardProperty(
            symbol: "person.crop.circle.badge.checkmark",
            title: draft.assigneesTitle(of: row),
            tint: draft.assignees == nil ? nil : Theme.Colors.appAccent,
            label: Text("member.assignees.title", bundle: .module),
            identifier: MacTasksIdentifiers.cardAssignees
        ) { picksAssignees = true }
        .macPopover(isPresented: $picksAssignees, width: 290) {
            MemberPicker(
                spaceId: spaceId,
                chosen: draft.chosenAssignees(of: row, me: me),
                models: models
            ) { ids in
                draft.assignees = ids
                picksAssignees = false
                focus = .title
            }
        }
    }
}

// MARK: - State
private extension TaskCard {

    func focused(_ field: Field) -> Binding<Bool> {
        Binding(
            get: { focus == field },
            set: { taken in
                if taken { focus = field } else if focus == field { focus = nil }
            }
        )
    }

    var dateTitle: String? {
        draft.date.map { day in
            let label = WorkFormatting.dayLabel(day, today: IsoDay.today())
            let time = WorkFormatting.timeRange(from: draft.timeFrom, to: draft.timeTo)
            return [label, time].compactMap { $0 }.joined(separator: " ")
        }
    }
}

/// A property of a card: its symbol while it is empty, the symbol with the value in the value's colour once it is set.
struct CardProperty: View {

    // MARK: - Dependencies
    let symbol: String
    let title: String?
    /// The value is a shared project.
    var isShared = false
    let tint: Color?
    let label: Text
    let identifier: String
    let action: () -> Void

    private static let height: CGFloat = 26

    // MARK: - Body
    var body: some View {
        Button(action: action) {
            HStack(spacing: 5) {
                Image(systemName: symbol).font(.system(size: 12))
                if let title { ProjectName(name: title, isShared: isShared, cap: 200) }
            }
            .font(MacTypography.body)
            .foregroundStyle(tint ?? .secondary)
            .frame(minHeight: Self.height)
            .macChip(tint: tint)
            .macRow(radius: Self.height / 2)
        }
        .buttonStyle(.plain)
        .macHelp(label)
        .accessibilityValue(Text(verbatim: title.map { ProjectName.spoken($0, isShared: isShared) } ?? ""))
        .accessibilityIdentifier(identifier)
    }
}
