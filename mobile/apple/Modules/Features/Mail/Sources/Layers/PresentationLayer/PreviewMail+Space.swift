import CoreKit

// MARK: - Links to a space
extension PreviewMail {

    private static let link = MailSpaceProjectView(
        project: MailSpaceProjectRef(spaceId: "s1", projectId: "p1"),
        phase: .ready,
        projectName: "Domácnost",
        spaceName: "Domácnost"
    )

    private static let subprojectLink = MailSpaceProjectView(
        project: MailSpaceProjectRef(spaceId: "s1", projectId: "p2"),
        phase: .ready,
        projectName: "Kuchyň",
        spaceName: "Domácnost"
    )

    static let unlinked = MailThreadSpaceState(
        canLink: true,
        suggested: MailSpaceProjectView(
            project: MailSpaceProjectRef(spaceId: "s2", projectId: "p3"),
            phase: .ready,
            projectName: "Tábor",
            spaceName: "Tábor"
        )
    )

    static let linked = MailThreadSpaceState(
        canLink: true,
        links: [link, subprojectLink],
        targets: [link, subprojectLink],
        suggested: MailSpaceProjectView(
            project: MailSpaceProjectRef(spaceId: "s2", projectId: "p3"),
            phase: .ready,
            projectName: "Tábor",
            spaceName: "Tábor"
        ),
        madeTask: MailSpaceMadeTask(
            item: MailSpaceItem(kind: .task, spaceId: "s1", itemId: "k9"),
            name: "Vybrat logo",
            spaceName: "Domácnost"
        )
    )

    static let linkedToAnUnavailableProject = MailThreadSpaceState(
        canLink: true,
        links: [MailSpaceProjectView(project: link.project, phase: .unavailable, usable: false, spaceName: "Domácnost")]
    )

    static let linking = MailThreadSpaceState(
        canLink: true,
        links: [link],
        targets: [link],
        picker: MailSpacePicker(
            projects: [
                ProjectRef(id: "p1", title: "Domácnost", spaceId: "s1", isShared: true),
                ProjectRef(id: "p4", title: "Koupelna", parentId: "p1", ancestors: ["Domácnost"], spaceId: "s1")
            ],
            projectsPhase: .ready
        )
    )

    static let linkRefused = MailThreadSpaceState(
        canLink: true,
        picker: MailSpacePicker(
            projects: [ProjectRef(id: "p3", title: "Tábor", spaceId: "s2", isShared: true)],
            projectsPhase: .ready,
            failure: MailSpaceFailure(kind: .rejected, refusal: .projectUnavailable)
        )
    )

    static let makingATask = MailThreadSpaceState(
        canLink: true,
        links: [link],
        targets: [link],
        taskForm: MailSpaceTaskForm(project: link, suggestedName: "Re: Nabídka na web")
    )

    /// The thread linked to a project of a space, whose file was copied there and whose other file was not.
    static let linkedThread: MailThreadState = {
        var state = thread
        state.space = linked
        state.messages = [
            MailMessageItem(
                emailId: "e2",
                fromName: "Petr Novák",
                fromAddress: "petr@novak.cz",
                toNames: ["David Třešňák"],
                date: "2026-10-20T12:41:00.000000Z",
                bodyText: "Dobrý den, posílám podklady.",
                attachments: [
                    MailAttachmentItem(
                        attachmentId: "a1",
                        filename: "logo_zdroj.svg",
                        contentType: "image/svg+xml",
                        byteSize: 1_200_000,
                        project: MailLinkedValue(text: "Web pro klienta", link: nil),
                        spaceCopies: [link.project: MailAttachmentCopy(
                            phase: .saved,
                            item: MailSpaceItem(kind: .file, spaceId: "s1", itemId: "f9")
                        )]
                    ),
                    MailAttachmentItem(
                        attachmentId: "a2",
                        filename: "podklady.zip",
                        contentType: "application/zip",
                        byteSize: 48_000_000,
                        project: MailLinkedValue(text: "Web pro klienta", link: nil),
                        savePhase: .saving,
                        spaceCopies: [link.project: MailAttachmentCopy(
                            phase: .failed,
                            failure: MailSpaceFailure(kind: .unavailable, unavailable: .attachmentTooLarge)
                        )]
                    )
                ],
                expanded: true
            )
        ]
        return state
    }()

    /// The threads linked to a project of a space.
    static let linkedThreads: MailThreadsState = {
        var state = threads
        state.spaceProject = link
        return state
    }()
}
