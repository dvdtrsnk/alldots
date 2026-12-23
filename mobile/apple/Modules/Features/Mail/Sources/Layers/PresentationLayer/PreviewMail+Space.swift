import CoreKit

// MARK: - Links to a space
extension PreviewMail {

    private static let spaces = [ShareSpace(id: "s1", name: "Rodina"), ShareSpace(id: "s2", name: "Oddíl")]

    private static let link = MailSpaceProjectView(
        project: MailSpaceProjectRef(spaceId: "s1", projectId: "p1"),
        phase: .ready,
        projectName: "Dům",
        spaceName: "Rodina"
    )

    static let unlinked = MailThreadSpaceState(spaces: spaces)

    static let linked = MailThreadSpaceState(
        spaces: spaces,
        link: link,
        madeTask: MailSpaceMadeTask(
            item: MailSpaceItem(kind: .task, spaceId: "s1", itemId: "k9"),
            name: "Vybrat logo",
            spaceName: "Rodina"
        )
    )

    static let linkedToAnUnavailableProject = MailThreadSpaceState(
        spaces: spaces,
        link: MailSpaceProjectView(project: link.project, phase: .unavailable, usable: false, spaceName: "Rodina")
    )

    static let linking = MailThreadSpaceState(
        spaces: spaces,
        link: link,
        picker: MailSpacePicker(
            spaceId: "s1",
            projects: [
                ProjectRef(id: "p1", title: "Dům"),
                ProjectRef(id: "p2", title: "Koupelna", parentId: "p1", ancestors: ["Dům"])
            ],
            projectsPhase: .ready
        )
    )

    static let linkRefused = MailThreadSpaceState(
        spaces: spaces,
        picker: MailSpacePicker(
            spaceId: "s2",
            projects: [ProjectRef(id: "p3", title: "Tábor")],
            projectsPhase: .ready,
            failure: MailSpaceFailure(kind: .rejected, refusal: .projectUnavailable)
        )
    )

    static let makingATask = MailThreadSpaceState(
        spaces: spaces,
        link: link,
        taskForm: MailSpaceTaskForm(suggestedName: "Re: Nabídka na web")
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
                        spaceCopy: MailAttachmentCopy(
                            phase: .saved,
                            item: MailSpaceItem(kind: .file, spaceId: "s1", itemId: "f9")
                        )
                    ),
                    MailAttachmentItem(
                        attachmentId: "a2",
                        filename: "podklady.zip",
                        contentType: "application/zip",
                        byteSize: 48_000_000,
                        project: MailLinkedValue(text: "Web pro klienta", link: nil),
                        savePhase: .saving,
                        spaceCopy: MailAttachmentCopy(
                            phase: .failed,
                            failure: MailSpaceFailure(kind: .unavailable, unavailable: .attachmentTooLarge)
                        )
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
