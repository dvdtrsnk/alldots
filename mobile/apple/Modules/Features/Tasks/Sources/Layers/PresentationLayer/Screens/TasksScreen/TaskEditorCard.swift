import CoreKit
import DesignSystem
import SwiftUI

/// The card a task is written in, for a new one and for one being edited: the task's circle, its title with the
/// button for Podrobnosti, its notes and the buttons of its properties.
struct TaskEditorCard: View {

    // MARK: - Dependencies
    @Binding var draft: TaskDraft
    /// A new task has the dashed circle; one being edited keeps the circle of its row.
    let isNew: Bool
    let projects: [TaskFilterOption]
    /// A new task cannot open its Podrobnosti before it has a title.
    let canOpenDetails: Bool
    var focus: FocusState<TasksScreen.EditorField?>.Binding
    let submit: () -> Void
    /// Escape on a hardware keyboard ends the card the way its checkmark does.
    let finish: () -> Void
    let openDetails: () -> Void
    /// The assignees chip of the card, `nil` where it offers none.
    let assignees: TaskAssigneesButton.Chip?
    let pickAssignees: (TaskAssigneesButton.Chip) -> Void

    // MARK: - State
    @Environment(\.accessibilityReduceMotion)
    private var reduceMotion
    /// False for a moment after a new card appears: its surface and everything but the circle and the title fade in.
    @State private var revealed: Bool
    @Environment(\.spaceControls)
    private var controls

    // MARK: - Init
    init(
        draft: Binding<TaskDraft>,
        isNew: Bool,
        projects: [TaskFilterOption],
        canOpenDetails: Bool,
        focus: FocusState<TasksScreen.EditorField?>.Binding,
        submit: @escaping () -> Void,
        finish: @escaping () -> Void,
        openDetails: @escaping () -> Void,
        assignees: TaskAssigneesButton.Chip? = nil,
        pickAssignees: @escaping (TaskAssigneesButton.Chip) -> Void = { _ in }
    ) {
        _draft = draft
        self.isNew = isNew
        self.projects = projects
        self.canOpenDetails = canOpenDetails
        self.focus = focus
        self.submit = submit
        self.finish = finish
        self.openDetails = openDetails
        self.assignees = assignees
        self.pickAssignees = pickAssignees
        _revealed = State(initialValue: !isNew)
    }

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.small) {
            HStack(alignment: .top, spacing: Theme.Spacing.small + 4) {
                ring
                titleField
                detailsButton.opacity(revealed ? 1 : 0)
            }
            notesField.padding(.leading, Self.inset).opacity(revealed ? 1 : 0)
            properties.opacity(revealed ? 1 : 0)
        }
        .padding(Self.padding)
        .background {
            RoundedRectangle(cornerRadius: Theme.Radius.card, style: .continuous)
                .fill(Theme.Colors.card)
                .shadow(color: .black.opacity(0.12), radius: 10, y: 3)
                .opacity(revealed ? 1 : 0)
        }
        .padding(.horizontal, isNew ? -Self.padding : 0)
        .padding(.top, isNew ? -Self.newRingLift : 0)
        .onAppear {
            guard isNew, !revealed else { return }
            withAnimation(reduceMotion ? nil : .easeOut(duration: 0.22)) { revealed = true }
        }
        .onKeyPress(.escape) {
            finish()
            return .handled
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(TasksIdentifiers.editor)
    }

    private static let inset: CGFloat = 28 + Theme.Spacing.small + 4
    private static let padding: CGFloat = Theme.Spacing.small + 4
    private static let ringTopPadding: CGFloat = 1

    /// The size of the circle, the same as that of the dashed circle of the row that opens a new card.
    static let ringSize: CGFloat = 26

    /// The height of the row with the dashed circle, which holds the circle in its middle.
    static let addRowHeight: CGFloat = 40

    /// How far the new card reaches above its row so that its circle stands exactly where the dashed circle of the
    /// row stood, with the card's surface growing out around it.
    private static let newRingLift: CGFloat = padding + ringTopPadding - (addRowHeight - ringSize) / 2
}

// MARK: - Subviews
private extension TaskEditorCard {

    var ring: some View {
        Circle()
            .strokeBorder(
                Theme.Colors.secondaryText,
                style: StrokeStyle(lineWidth: 1.5, dash: isNew ? [2, 3] : [])
            )
            .frame(width: Self.ringSize, height: Self.ringSize)
            .padding(.top, Self.ringTopPadding)
            .accessibilityHidden(true)
    }

    var titleField: some View {
        TextField(text: $draft.title, prompt: Text(verbatim: ""), axis: .vertical) {
            Text("tasks.row.title", bundle: .module)
        }
        .textInput(.prose)
        .focused(focus, equals: .title)
        .submitLabel(.done)
        .onSubmit(submit)
        .onChange(of: draft.title) { _, title in
            // A multi-line field takes Return as a line break; it ends the title instead.
            guard title.contains(where: \.isNewline) else { return }
            draft.title = String(title.filter { !$0.isNewline })
            submit()
        }
        .accessibilityIdentifier(TasksIdentifiers.editorTitle)
    }

    var detailsButton: some View {
        Button(action: openDetails) {
            Image(systemName: "info.circle").font(.title3)
        }
        .buttonStyle(.borderless)
        .disabled(!canOpenDetails)
        .accessibilityLabel(Text("tasks.editor.details", bundle: .module))
        .accessibilityIdentifier(TasksIdentifiers.editorDetails)
    }

    var notesField: some View {
        TextField(text: $draft.notes, axis: .vertical) {
            Text("tasks.editor.notes", bundle: .module)
        }
        .textInput(.prose)
        .focused(focus, equals: .notes)
        .foregroundStyle(Theme.Colors.secondaryText)
        .accessibilityIdentifier(TasksIdentifiers.editorNotes)
    }

    var properties: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: Theme.Spacing.small) {
                TaskDateButton(draft: $draft, picked: refocus)
                if draft.date != nil && controls.offersDayTime { TaskTimeButton(draft: $draft, picked: refocus) }
                TaskProjectButton(draft: $draft, projects: projects, picked: refocus)
                if let assignees {
                    TaskAssigneesButton(title: assignees.title) { pickAssignees(assignees) }
                }
                flagButton
            }
            .padding(.vertical, 2)
        }
        .padding(.leading, Self.inset)
    }

    var flagButton: some View {
        Button { draft.flagged.toggle() } label: {
            TaskPropertyLabel(
                symbol: draft.flagged ? "flag.fill" : "flag",
                title: nil,
                tint: draft.flagged ? .orange : nil
            )
        }
        .propertyButton(isChip: false)
        .accessibilityLabel(Text("tasks.editor.flag", bundle: .module))
        .accessibilityValue(Text(draft.flagged ? "tasks.editor.flag.on" : "tasks.editor.flag.off", bundle: .module))
        .accessibilityAddTraits(draft.flagged ? .isSelected : [])
        .accessibilityIdentifier(TasksIdentifiers.editorFlag)
    }

    func refocus() {
        focus.wrappedValue = .title
    }
}
