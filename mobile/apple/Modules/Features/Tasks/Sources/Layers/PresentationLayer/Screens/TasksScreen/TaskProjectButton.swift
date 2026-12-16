import CoreKit
import DesignSystem
import SwiftUI

/// The project button of a task's card: a glass circle that becomes a chip with the project's name in its colour once
/// one is chosen. Its menu lists the projects with the path of each, and none.
struct TaskProjectButton: View {

    // MARK: - Dependencies
    @Binding var draft: TaskDraft
    let projects: [TaskFilterOption]
    /// Runs after a project was picked, so the card gets the keyboard back.
    let picked: () -> Void

    // MARK: - Body
    var body: some View {
        Menu {
            Picker(selection: project) {
                Label { Text("tasks.editor.project.none", bundle: .module) } icon: { Image(systemName: "xmark") }
                    .tag(String?.none)
                ForEach(projects) { option in
                    Label { Text(ProjectPath.text(option.path)) } icon: { Image(systemName: "circle.fill") }
                        .tint(Color(hex: option.color))
                        .tag(String?.some(option.id))
                }
            } label: {
                Text("tasks.editor.project", bundle: .module)
            }
            .pickerStyle(.inline)
        } label: {
            TaskPropertyLabel(symbol: "folder", title: chosen?.title, tint: tint)
        }
        .propertyButton(isChip: chosen != nil)
        .accessibilityLabel(Text("tasks.editor.project", bundle: .module))
        .accessibilityValue(Text(chosen?.title ?? ""))
        .accessibilityIdentifier(TasksIdentifiers.editorProject)
    }
}

// MARK: - State
private extension TaskProjectButton {

    var chosen: TaskFilterOption? { projects.first { $0.id == draft.projectId } }

    var tint: Color? { chosen.map { Color(hex: $0.color) ?? Theme.Colors.accent } }

    var project: Binding<String?> {
        Binding(
            get: { draft.projectId },
            set: {
                draft.projectId = $0
                picked()
            }
        )
    }
}
