import CoreKit

/// Cards for previews: a task to approve, and the stack behind it.
enum InboxPreviewData {

    static let task = InboxCard(
        id: "task",
        type: .task,
        origin: InboxOrigin(
            kind: .capture,
            text: "Tomorrow at 9 send the invoice to Alza for September.",
            date: "2026-10-16",
            time: "08:12",
            typeLabel: "Task",
            attachments: [InboxAttachment(id: "a1", name: "Invoice.pdf", mediaType: "application/pdf")]
        ),
        targets: ["Tasks"],
        groups: [
            InboxGroup(
                key: "main",
                fields: [
                    InboxField(
                        key: "name",
                        type: .text,
                        label: "Name",
                        required: true,
                        text: "Send the invoice to Alza"
                    ),
                    InboxField(
                        key: "date",
                        type: .datetime,
                        label: "Date",
                        date: "2026-10-17",
                        time: "09:00",
                        showTime: true
                    ),
                    InboxField(key: "allDay", type: .toggle, label: "All day"),
                    InboxField(
                        key: "project",
                        type: .select,
                        label: "Project",
                        selected: [InboxChoice(id: "p1", label: "Accounting", color: "#34C759", selected: true)],
                        needsPicker: true
                    )
                ]
            )
        ]
    )

    /// A card that may go into a space and stays personal.
    static let shareable = InboxCard(id: "shareable", type: .task, destination: InboxDestination(omitted: ["People"]))

    static let headedForSpace = InboxCard(
        id: "headed",
        type: .task,
        destination: InboxDestination(
            target: InboxSpaceTarget(spaceId: "s1", spaceName: "Family", project: garden),
            omitted: ["People", "Tags"],
            shared: InboxSharedContent(
                values: [
                    InboxSharedValue(key: "description", label: "Description", content: .text("Bring the ladder.")),
                    InboxSharedValue(key: "timeTo", label: "To", content: .clock("10:00")),
                    InboxSharedValue(key: "recurrence", label: "Repeats", content: .empty)
                ],
                items: [
                    InboxSharedItem(
                        name: "Jana",
                        database: "People",
                        values: [InboxSharedValue(key: "phones", label: "Phones", content: .text("+420 600 000 000"))]
                    )
                ],
                hasUnnamed: true
            )
        )
    )

    static let refused = InboxCard(
        id: "refused",
        type: .task,
        destination: headedForSpace.destination,
        refusal: .projectUnavailable
    )

    static func destinations(_ phase: ChoicesPhase) -> InboxDestinationPicker {
        InboxDestinationPicker(
            cardId: "headed",
            spaces: [ShareSpace(id: "s1", name: "Family"), ShareSpace(id: "s2", name: "Club")],
            spaceId: "s1",
            projects: phase == .ready ? [garden, ProjectRef(id: "p2", title: "Holidays")] : [],
            projectsPhase: phase
        )
    }

    private static let garden = ProjectRef(id: "p1", title: "Garden", parentId: "p0", ancestors: ["House"])

    static let content = InboxContent(
        cards: [
            task,
            InboxCard(id: "second", type: .person),
            InboxCard(id: "third", type: .event)
        ]
    )
}
