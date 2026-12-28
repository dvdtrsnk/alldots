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

    static let headedForSpace = InboxCard(
        id: "headed",
        type: .task,
        groups: [projectGroup(InboxChoice(id: "p1", label: "Domácnost", selected: true, isShared: true))],
        destination: InboxDestination(
            target: InboxSpaceTarget(spaceId: "s1", spaceName: "Domácnost", project: household),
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

    /// A card headed for a subproject of a shared project, which carries no mark.
    static let headedForSubproject = InboxCard(
        id: "subproject",
        type: .task,
        groups: [projectGroup(InboxChoice(id: "p2", label: "Domácnost > Kuchyň", selected: true))],
        destination: InboxDestination(
            target: InboxSpaceTarget(spaceId: "s1", spaceName: "Domácnost", project: kitchen)
        )
    )

    private static let household = ProjectRef(id: "p1", title: "Domácnost", spaceId: "s1", isShared: true)
    private static let kitchen = ProjectRef(
        id: "p2",
        title: "Kuchyň",
        parentId: "p1",
        ancestors: ["Domácnost"],
        spaceId: "s1"
    )

    private static func projectGroup(_ choice: InboxChoice) -> InboxGroup {
        InboxGroup(
            key: "main",
            fields: [InboxField(key: "project", type: .select, label: "Project", selected: [choice])]
        )
    }

    static let content = InboxContent(
        cards: [
            task,
            InboxCard(id: "second", type: .person),
            InboxCard(id: "third", type: .event),
            headedForSpace,
            headedForSubproject
        ]
    )
}
