import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// The form that makes a task in a linked shared project: the name, which starts as the subject of the conversation,
/// and an optional day. It says who will see the task. The model closes it once the task is made, and says here why it
/// was not.
struct MailProjectTaskForm: View {

    // MARK: - Dependencies
    let form: MailSpaceTaskForm
    let isCreating: Bool
    let send: (MailThreadAction) -> Void

    // MARK: - State
    @State private var name: String
    @State private var hasDay = false
    @State private var day = Date.now
    @FocusState private var isNaming: Bool

    // MARK: - Init
    init(form: MailSpaceTaskForm, isCreating: Bool, send: @escaping (MailThreadAction) -> Void) {
        self.form = form
        self.isCreating = isCreating
        self.send = send
        _name = State(initialValue: form.suggestedName)
    }

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: MacMetrics.Spacing.small) {
            TextField(text: $name, axis: .vertical) { Text("mail.space.task.name", bundle: .module) }
                .focused($isNaming)
                .macInitialFocus($isNaming)
                .accessibilityIdentifier(MacMailIdentifiers.spaceTaskName)
            Toggle(isOn: $hasDay) { Text("mail.space.task.hasDay", bundle: .module) }
                .accessibilityIdentifier(MacMailIdentifiers.spaceTaskHasDay)
            if hasDay {
                DatePicker(selection: $day, displayedComponents: .date) {
                    Text("mail.space.task.day", bundle: .module)
                }
                .accessibilityIdentifier(MacMailIdentifiers.spaceTaskDay)
            }
            if let spaceName = form.project.spaceName {
                Text(verbatim: mailText("mail.space.task.noticeIn", spaceName))
                    .font(MacTypography.caption)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier(MacMailIdentifiers.spaceTaskNotice)
            }
            if let failure = form.failure {
                Text(verbatim: failure.message)
                    .font(MacTypography.caption)
                    .foregroundStyle(Theme.Colors.destructive)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier(MacMailIdentifiers.spaceFailure)
            }
            HStack {
                Spacer(minLength: 0)
                Button(action: create) {
                    Text(isCreating ? "mail.space.task.creating" : "mail.space.task.create", bundle: .module)
                }
                .macButton(.primary)
                .keyboardShortcut(.return, modifiers: .command)
                .disabled(!canCreate)
                .accessibilityIdentifier(MacMailIdentifiers.spaceTaskCreate)
            }
        }
        .font(MacTypography.body)
        .disabled(isCreating)
        .padding(MacMetrics.Spacing.medium)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacMailIdentifiers.spaceTaskForm)
    }
}

// MARK: - Private
private extension MailProjectTaskForm {

    var canCreate: Bool {
        !isCreating && !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    func create() {
        send(.space(.createTask(name: name, day: hasDay ? IsoDay.string(from: day) : nil)))
    }
}

// MARK: - Preview
#Preview {
    MailProjectTaskForm(
        form: MailSpaceTaskForm(
            project: MailSpaceProjectView(
                project: MailSpaceProjectRef(spaceId: "s1", projectId: "p1"), phase: .ready,
                projectName: "Roof", spaceName: "Cottage"
            ),
            suggestedName: "Quote for the roof"
        ),
        isCreating: false,
        send: { _ in }
    )
    .frame(width: 320)
}
