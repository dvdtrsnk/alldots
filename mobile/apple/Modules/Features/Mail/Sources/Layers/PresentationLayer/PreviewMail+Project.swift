import CoreKit

// MARK: - A shared project's mail
extension PreviewMail {

    static let projectMail = ProjectMailState(
        phase: .content,
        threads: [
            ProjectMailThreadItem(
                threadId: "t1",
                subject: "Nabídka na střechu",
                senderName: "Jan Novák",
                senderAddress: "jan@example.com",
                lastMessageAt: "2026-11-20T09:30:00.000Z",
                preview: "Posílám slíbenou nabídku.",
                messageCount: 2,
                hasAttachment: true,
                addedByName: "Eva"
            )
        ]
    )

    static let projectThread = ProjectMailThreadState(
        phase: .content,
        subject: "Nabídka na střechu",
        projects: [ProjectMailProject(id: "p1", name: "Chata")],
        addedBy: ["Eva"],
        messages: thread.messages,
        canEdit: true,
        canRemove: true,
        canReply: true
    )
}
