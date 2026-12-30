import CoreKit
import MacKit
import SwiftUI

/// The Tasks area: the task lists, the details of a task or an event and the panel of a new task.
public enum MacTasksPages: MacAreaPages {

    public static func view(for destination: MacDestination, models: any ScreenModelFactory) -> AnyView? {
        switch destination {
        case .tasks(let start): AnyView(TasksPage(start: start, models: models))
        case .item(let kind, let id, let spaceId):
            AnyView(ItemDetailsPage(kind: kind, itemId: id, spaceId: spaceId, models: models))
        case .start, .inbox, .journal, .calendar, .invitations, .meeting, .collection, .collectionItem, .note,
             .mail,
             .mailThread, .mailCompose, .projectMailSignals, .projectMail, .semp, .projectAgent, .aiChanges, .habits,
             .habit, .sleep, .recordings, .transcript, .trash, .settings, .pending: nil
        }
    }

    /// The picker of the people of the shared project of `spaceId`; `done` gets the picked user ids.
    public static func memberPicker(
        spaceId: String,
        chosen: [String],
        models: any ScreenModelFactory,
        done: @escaping @MainActor ([String]) -> Void
    ) -> AnyView {
        AnyView(MemberPicker(spaceId: spaceId, chosen: chosen, models: models, done: done))
    }

    public static func quickCreate(_ what: MacQuickCreate, models: any ScreenModelFactory) -> AnyView? {
        switch what {
        case .task(let projectId): AnyView(TaskQuickCreate(projectId: projectId, models: models))
        case .event, .project, .capture, .mail, .recording: nil
        }
    }
}
