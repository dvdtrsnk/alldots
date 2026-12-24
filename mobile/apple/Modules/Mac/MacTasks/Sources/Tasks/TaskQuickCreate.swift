import CoreKit
import DesignSystem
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
    @State private var isSending = false

    // MARK: - Init
    init(projectId: String?, models: any ScreenModelFactory) {
        _store = StateObject(wrappedValue: ScreenStore(models.makeTasks(start: TasksStart(projectId: projectId))))
        _draft = State(initialValue: TaskDraft(date: IsoDay.today(), projectId: projectId))
    }

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            TaskCard(
                draft: $draft,
                isNew: true,
                hasSurface: false,
                projects: store.state.projectOptions,
                focus: $focus,
                submit: { create(openDetails: false) },
                finish: { navigator.endCreate() },
                openDetails: { create(openDetails: true) }
            )
            .disabled(isSending)
            if let notice = store.state.notice {
                HintText(text: Text(verbatim: Optional(notice).macMessage).foregroundStyle(Theme.Colors.destructive))
                    .accessibilityIdentifier(MacTasksIdentifiers.notice)
            }
        }
        .frame(minWidth: 480, maxWidth: .infinity)
        .padding(6)
        .observing(store) { effect in
            switch effect {
            case .openDetails(let id, nil):
                navigator.open(.item(kind: .task, id: id), .peek)
                navigator.endCreate()
            // The Mac has no page of a task of a space.
            case .openDetails, .added: navigator.endCreate()
            // The draft is still in the panel, with the reason under it.
            case .addRefused: isSending = false
            }
        }
        .macSavesOnLeaving { store.keep(while: \.saving, isRefused: { $0.notice != nil }) }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacTasksIdentifiers.quickCreate)
    }

    /// Sends the task once; its effect says what became of it.
    private func create(openDetails: Bool) {
        guard !isSending, let add = draft.addAction(openDetails: openDetails) else { return }
        isSending = true
        store.send(.dismissNotice)
        store.send(add)
    }
}
