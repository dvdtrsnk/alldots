import CoreKit
import DesignSystem
import SwiftUI

/// The sheet that makes a task in the linked project of the space: the name, which starts as the subject of the thread,
/// and an optional day. It says that the members of the space will see the task. The shared ViewModel closes the sheet
/// once the task is made, and says here why it was not.
struct MailSpaceTaskSheet: View {

    // MARK: - Dependencies
    let state: MailThreadSpaceState
    let send: (MailThreadSpaceAction) -> Void

    // MARK: - State
    @State private var name: String
    @State private var hasDay = false
    @State private var day = Date.now

    // MARK: - Init
    init(state: MailThreadSpaceState, send: @escaping (MailThreadSpaceAction) -> Void) {
        self.state = state
        self.send = send
        _name = State(initialValue: state.taskForm?.suggestedName ?? "")
    }

    // MARK: - Body
    var body: some View {
        NavigationStack {
            Form {
                nameSection
                daySection
                if let failure = state.taskForm?.failure { MailSpaceFailureSection(failure: failure) }
            }
            .formStyle(.grouped)
            .disabled(state.creatingTask)
            .navigationTitle(Text("mail.space.task.title", bundle: .module))
            .inlineNavigationTitle()
            .toolbar {
                PlainToolbarItem(placement: .cancellationAction) {
                    Button { send(.closeTaskForm) } label: { Image(systemName: "xmark") }
                        .accessibilityLabel(Text("mail.space.close", bundle: .module))
                        .accessibilityIdentifier(MailIdentifiers.spaceTaskClose)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(action: create) {
                        Text(
                            state.creatingTask ? "mail.space.task.creating" : "mail.space.task.create",
                            bundle: .module
                        )
                    }
                    .disabled(!canCreate)
                    .accessibilityIdentifier(MailIdentifiers.spaceTaskCreate)
                }
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MailIdentifiers.spaceTaskSheet)
    }
}

// MARK: - Subviews
private extension MailSpaceTaskSheet {

    var nameSection: some View {
        Section {
            TextField(text: $name, axis: .vertical) { Text("mail.space.task.name", bundle: .module) }
                .accessibilityIdentifier(MailIdentifiers.spaceTaskName)
        } footer: {
            Text(verbatim: notice).accessibilityIdentifier(MailIdentifiers.spaceTaskNotice)
        }
    }

    var daySection: some View {
        Section {
            Toggle(isOn: $hasDay) { Text("mail.space.task.hasDay", bundle: .module) }
                .accessibilityIdentifier(MailIdentifiers.spaceTaskHasDay)
            if hasDay {
                DatePicker(selection: $day, displayedComponents: .date) {
                    Text("mail.space.task.day", bundle: .module)
                }
                .accessibilityIdentifier(MailIdentifiers.spaceTaskDay)
            }
        }
    }
}

// MARK: - Private
private extension MailSpaceTaskSheet {

    /// Who will see the task: the members of the space, by its name once that is read.
    var notice: String {
        guard let space = state.taskForm?.project.spaceName else {
            return String(localized: "mail.space.task.notice", bundle: .module)
        }
        return String(format: String(localized: "mail.space.task.noticeIn", bundle: .module), locale: .current, space)
    }

    var canCreate: Bool {
        !state.creatingTask && state.taskForm != nil && !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    func create() {
        send(.createTask(name: name, day: hasDay ? IsoDay.string(from: day) : nil))
    }
}

// MARK: - Preview
#Preview {
    MailSpaceTaskSheet(state: PreviewMail.makingATask, send: { _ in })
}
