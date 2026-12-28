import CoreKit
import MacKit
import SwiftUI

private let anna = MemberView(userId: "1", name: "Anna Nováková", former: false)
private let others = [
    MemberView(userId: "2", name: "Bořek Malý", former: false),
    MemberView(userId: "3", name: "Cyril Veselý", former: false),
    MemberView(userId: "4", name: "Dana Krátká", former: true)
]

#Preview("List with shared tasks") {
    let row = { (id: String, people: [MemberView], readOnly: Bool) in
        TaskRow(
            id: id, title: "Natřít plot", projectId: "p", projectTitle: "Chata", spaceId: "s", readOnly: readOnly,
            projectShared: true, assignees: people
        )
    }
    let models = ScriptedScreenModelFactory()
    models.tasks = { _ in
        ScriptedTasksScreenModel(state: TasksState(
            phase: .content, tab: .all,
            groups: [TaskGroup(kind: .noDate, rows: [
                row("1", [anna], false), row("2", [anna, others[0]], false), row("4", [anna] + others, false),
                row("r", [anna], true)
            ])],
            unavailableProjects: ["Rodina"], offersAssignedToMe: true
        ))
    }
    return TasksPage(start: TasksStart(tab: .all), models: models).frame(width: 640, height: 480)
}

#Preview("Details of a shared task, editor") { detailsPreview(.task, readOnly: false) }

#Preview("Details of a shared task, viewer") { detailsPreview(.task, readOnly: true) }

#Preview("Details of a shared event, viewer") { detailsPreview(.event, readOnly: true) }

@MainActor
private func detailsPreview(_ kind: ItemKind, readOnly: Bool) -> some View {
    let models = ScriptedScreenModelFactory()
    models.space = { id in
        let space = ScriptedSpaceScreenModelFactory(id)
        space.itemDetails = { _, _ in
            ScriptedItemDetailsScreenModel(state: ItemDetailsState(
                phase: .content, kind: kind, title: "Natřít plot",
                project: ProjectRef(id: "p", title: "Chata", spaceId: id, isShared: true),
                readOnly: readOnly, assignees: [anna] + others
            ))
        }
        return space
    }
    return ItemDetailsPage(kind: kind, itemId: "t", spaceId: "s", models: models)
        .frame(width: 620, height: 640)
}
