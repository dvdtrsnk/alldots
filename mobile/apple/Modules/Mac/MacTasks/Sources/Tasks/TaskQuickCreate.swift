import CoreKit
import MacKit
import SwiftUI

/// The panel that adds a task from anywhere: the card of a new task, which closes with the task.
struct TaskQuickCreate: View {

    // MARK: - Dependencies
    @StateObject private var store: TasksStore
    @Environment(\.macNavigator)
    private var navigator

    // MARK: - State
    @State private var draft: TaskDraft
    @State private var focus: TaskCard.Field? = .title

    // MARK: - Init
    init(projectId: String?, models: any ScreenModelFactory) {
        _store = StateObject(wrappedValue: ScreenStore(models.makeTasks(start: TasksStart(projectId: projectId))))
        _draft = State(initialValue: TaskDraft(date: IsoDay.today(), projectId: projectId))
    }

    // MARK: - Body
    var body: some View {
        TaskCard(
            draft: $draft,
            isNew: true,
            projects: store.state.projectOptions,
            focus: $focus,
            submit: { create(openDetails: false) },
            finish: { navigator.endCreate() },
            openDetails: { create(openDetails: true) }
        )
        .frame(width: 480)
        .padding(12)
        .observing(store) { effect in
            switch effect {
            case .openDetails(let id):
                navigator.open(.item(kind: .task, id: id), .peek)
                navigator.endCreate()
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacTasksIdentifiers.quickCreate)
    }

    /// The panel closes at once, or with the details of the task once it is stored.
    private func create(openDetails: Bool) {
        guard let add = draft.addAction(openDetails: openDetails) else { return }
        store.send(add)
        guard !openDetails else { return }
        store.finishSaving { $0.saving }
        navigator.endCreate()
    }
}
