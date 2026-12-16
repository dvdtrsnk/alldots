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

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.small) {
            HStack(alignment: .top, spacing: Theme.Spacing.small + 4) {
                ring
                titleField
                detailsButton
            }
            notesField.padding(.leading, Self.inset)
            properties
        }
        .padding(Theme.Spacing.small + 4)
        .background(
            Theme.Colors.card,
            in: RoundedRectangle(cornerRadius: Theme.Radius.card, style: .continuous)
        )
        .shadow(color: .black.opacity(0.12), radius: 10, y: 3)
        .onKeyPress(.escape) {
            finish()
            return .handled
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(TasksIdentifiers.editor)
    }

    private static let inset: CGFloat = 28 + Theme.Spacing.small + 4
}

// MARK: - Subviews
private extension TaskEditorCard {

    var ring: some View {
        Circle()
            .strokeBorder(
                Theme.Colors.secondaryText,
                style: StrokeStyle(lineWidth: 1.5, dash: isNew ? [2, 3] : [])
            )
            .frame(width: 26, height: 26)
            .padding(.top, 1)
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
                if draft.date != nil { TaskTimeButton(draft: $draft, picked: refocus) }
                TaskProjectButton(draft: $draft, projects: projects, picked: refocus)
                flagButton
            }
            .padding(.vertical, 2)
        }
        .scrollClipDisabled()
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
