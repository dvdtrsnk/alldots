import CoreKit
import MacKit
@testable import MacMail
import SwiftUI
import XCTest

@MainActor
final class MailConversationTests: XCTestCase {

    private func messages(_ count: Int, open: Int?) -> [MailMessageItem] {
        (0..<count).map { index in
            MailMessageItem(emailId: "e\(index)", fromName: "", fromAddress: "", expanded: index == open)
        }
    }

    func testTheMiddleOfALongConversationIsOneLineWithTheFirstAndTheLastTwoShown() {
        XCTAssertEqual(MailConversationView.hiddenRange(messages(14, open: 13)), 1..<12)
        XCTAssertEqual(MailConversationView.hiddenRange(messages(6, open: 5)), 1..<4)
        XCTAssertNil(MailConversationView.hiddenRange(messages(5, open: 4)))
        XCTAssertNil(MailConversationView.hiddenRange(messages(14, open: nil)))
        XCTAssertNil(MailConversationView.hiddenRange([]))
    }
    // MARK: - Semp's reply
    func testWhatIsTypedOverSempsReplyStaysUntilTheReplyIsGone() {
        func draft(_ id: String, _ body: String) -> MailSempDraft { MailSempDraft(id: id, body: body, recipients: []) }
        var reply = MailSempReply()
        reply.show(draft("a", "First"))
        reply.show(draft("a", "Second"))
        XCTAssertEqual(reply.text, "Second")
        reply.text = "Mine"
        for next in [draft("a", "Third"), draft("b", "Another")] {
            reply.show(next)
            XCTAssertEqual(reply.text, "Mine")
        }
        reply.show(nil)
        reply.show(draft("c", "Next"))
        XCTAssertEqual(reply.text, "Next")
    }

    // MARK: - Writes
    func testAWriteIsFinishedAlsoWhenItsConversationIsLeft() async throws {
        let file = MailAttachmentItem(
            attachmentId: "f", filename: "a.pdf", contentType: "application/pdf", byteSize: 1,
            project: MailLinkedValue(text: nil, link: nil), savePhase: .saving
        )
        let message = MailMessageItem(emailId: "e", fromName: "", fromAddress: "", attachments: [file])
        let copied = MailAttachmentItem(
            attachmentId: "f", filename: "a.pdf", contentType: "application/pdf", byteSize: 1,
            project: MailLinkedValue(text: nil, link: nil),
            spaceCopies: [MailSpaceProjectRef(spaceId: "s", projectId: "p"): MailAttachmentCopy(phase: .saving)]
        )
        let copying = MailMessageItem(emailId: "e", fromName: "", fromAddress: "", attachments: [copied])
        for busy in [
            MailThreadState(acting: true), MailThreadState(creatingTask: true), MailThreadState(sendPhase: .sending),
            MailThreadState(messages: [message]), MailThreadState(messages: [copying]),
            MailThreadState(space: MailThreadSpaceState(writingLink: true)),
            MailThreadState(space: MailThreadSpaceState(creatingTask: true)),
            MailThreadState(space: MailThreadSpaceState(question: MailShareQuestion(project: link("p"))))
        ] {
            let model = ScriptedMailThreadScreenModel(state: busy)
            weak var left: MailThreadStore?
            do {
                let store = MailThreadStore(model)
                left = store
                store.sendKeeping(.markUnread)
            }
            try await Task.sleep(for: .milliseconds(150))
            XCTAssertNotNil(left)
            model.publish(MailThreadState())
            for _ in 0..<200 where left != nil { try await Task.sleep(for: .milliseconds(10)) }
            XCTAssertNil(left)
        }
    }

    func testSignalsAreSavedAlsoWhenTheirPageIsLeft() async throws {
        for busy in [ProjectMailSignalsState(saving: true), ProjectMailSignalsState(assigning: true)] {
            let model = ScriptedProjectMailSignalsScreenModel(state: busy)
            weak var left: MailSignalsStore?
            do {
                let store = MailSignalsStore(model)
                left = store
                store.sendKeeping(.save)
            }
            try await Task.sleep(for: .milliseconds(150))
            XCTAssertNotNil(left)
            model.publish(ProjectMailSignalsState())
            for _ in 0..<200 where left != nil { try await Task.sleep(for: .milliseconds(10)) }
            XCTAssertNil(left)
        }
    }

    // MARK: - Shared projects
    func testNothingSharedIsDrawnWithoutALinkAndWithoutARightToLink() async throws {
        let page = try await shown(MailThreadSpaceState())
        defer { page.close() }
        XCTAssertFalse(page.identifiers().contains { $0.hasPrefix("mail.thread.space.") })
    }

    func testEveryLinkTheSuggestionAndTheButtonAreDrawn() async throws {
        let page = try await shown(MailThreadSpaceState(
            canLink: true,
            links: [link("p1"), link("p2", usable: false)],
            targets: [link("p1")],
            suggested: link("p3")
        ))
        defer { page.close() }
        let identifiers = page.identifiers()
        for expected in [
            MacMailIdentifiers.spaceLink + ".p1", MacMailIdentifiers.spaceLink + ".p2",
            MacMailIdentifiers.spaceSuggested, MacMailIdentifiers.spaceLinkAdd,
            MacMailIdentifiers.spaceTaskAdd + ".p1"
        ] {
            XCTAssertTrue(identifiers.contains(expected), expected)
        }
        XCTAssertFalse(identifiers.contains(MacMailIdentifiers.spaceTaskAdd + ".p2"), "a gone project takes no task")
    }

    func testASuggestionOnlyAsks() async throws {
        let model = ScriptedMailThreadScreenModel(state: state(MailThreadSpaceState(suggested: link("p3"))))
        let page = try await shown(model)
        defer { page.close() }
        page.press(MacMailIdentifiers.spaceSuggested)
        await page.until { !model.actions.isEmpty }
        XCTAssertEqual(model.actions.last, .space(.link(spaceId: "s", projectId: "p3")))
    }

    func testEveryLinkedProjectTakesACopyAndShowsHowItWent() async throws {
        let refused = MailSpaceFailure(kind: .rejected, refusal: .notOwner)
        let file = MailAttachmentItem(
            attachmentId: "f", filename: "a.pdf", contentType: "application/pdf", byteSize: 1,
            project: MailLinkedValue(text: nil, link: nil),
            spaceCopies: [
                MailSpaceProjectRef(spaceId: "s", projectId: "p1"): MailAttachmentCopy(phase: .saving),
                MailSpaceProjectRef(spaceId: "s", projectId: "p2"):
                    MailAttachmentCopy(phase: .failed, failure: refused),
                MailSpaceProjectRef(spaceId: "s", projectId: "p3"): MailAttachmentCopy(
                    item: MailSpaceItem(kind: .file, spaceId: "s", itemId: "i")
                )
            ]
        )
        let message = MailMessageItem(
            emailId: "e", fromName: "", fromAddress: "", attachments: [file], expanded: true
        )
        let model = ScriptedMailThreadScreenModel(state: state(
            MailThreadSpaceState(targets: [link("p1"), link("p2"), link("p3")]), messages: [message]
        ))
        let page = try await shown(model)
        defer { page.close() }
        let identifiers = page.identifiers()
        XCTAssertTrue(identifiers.contains(MacMailIdentifiers.attachmentCopyingPrefix + "f.p1"))
        XCTAssertTrue(identifiers.contains(MacMailIdentifiers.attachmentCopyFailurePrefix + "f.p2"))
        page.press(MacMailIdentifiers.attachmentCopyOpenPrefix + "f.p3")
        await page.until { !model.actions.isEmpty }
        XCTAssertEqual(
            model.actions.last, .open(.inSpace(MailSpaceItem(kind: .file, spaceId: "s", itemId: "i")))
        )
    }

    func testALinkThatTakesNoTaskAndNoCopyOffersNeither() async throws {
        let file = MailAttachmentItem(
            attachmentId: "f", filename: "a.pdf", contentType: "application/pdf", byteSize: 1,
            project: MailLinkedValue(text: nil, link: nil)
        )
        let message = MailMessageItem(
            emailId: "e", fromName: "", fromAddress: "", attachments: [file], expanded: true
        )
        for targets in [[], [link("p1")]] {
            let page = try await shown(ScriptedMailThreadScreenModel(state: state(
                MailThreadSpaceState(links: [link("p1")], targets: targets), messages: [message]
            )))
            let identifiers = page.identifiers()
            XCTAssertTrue(identifiers.contains(MacMailIdentifiers.spaceLink + ".p1"))
            XCTAssertEqual(identifiers.contains(MacMailIdentifiers.spaceTaskAdd + ".p1"), !targets.isEmpty)
            XCTAssertEqual(identifiers.contains(MacMailIdentifiers.attachmentCopyMenuPrefix + "f"), !targets.isEmpty)
            page.close()
        }
    }

    func testTheChipOfASharedProjectIsReadWithItsMark() async throws {
        let shared = MailSpaceProjectView(
            project: MailSpaceProjectRef(spaceId: "s", projectId: "p"), phase: .ready, usable: true,
            projectName: "Cottage", spaceName: "Cottage"
        )
        let page = try await shown(MailThreadSpaceState(links: [shared, link("p1")]))
        defer { page.close() }
        let mark = ", " + mailText("project.shared")
        XCTAssertEqual(page.labels().filter { $0.hasSuffix(mark) }, [shared.accessibilityText])
    }

    func testTheQuestionAboutAProjectIsAnswered() async throws {
        let asked = MailThreadSpaceState(question: MailShareQuestion(project: link("p1")))
        for isConfirmed in [true, false] {
            let model = ScriptedMailThreadScreenModel(state: state(asked))
            let page = try await shown(model)
            defer { page.close() }
            await page.until { !page.sheetButtons.isEmpty }
            try press(page, cancel: !isConfirmed)
            await page.until { !model.actions.isEmpty }
            XCTAssertEqual(model.actions.first, .space(isConfirmed ? .confirmLink : .dismissLink))
        }
    }

    func testAQuestionNobodyCanAnswerAnyMoreIsDropped() async throws {
        let model = ScriptedMailThreadScreenModel(state: state(
            MailThreadSpaceState(question: MailShareQuestion(project: link("p1")))
        ))
        let page = try await shown(model)
        await page.until { model.observations > 0 }
        page.close()
        await page.until { !model.actions.isEmpty }
        XCTAssertEqual(model.actions.last, .space(.dismissLink))
    }

    func testTakingAConversationOutOfAProjectAsksFirst() async throws {
        let project = link("p1")
        for isConfirmed in [true, false] {
            let model = ScriptedMailThreadScreenModel(state: state(MailThreadSpaceState(links: [project])))
            let view = MailConversationView(
                store: MailThreadStore(model), drafts: [], onClose: {}, takingOut: project
            )
            let page = try ShownPage(AnyView(view))
            defer { page.close() }
            await page.until { !page.sheetButtons.isEmpty }
            XCTAssertTrue(model.actions.isEmpty)
            try press(page, cancel: !isConfirmed)
            await page.until { page.sheet == nil }
            XCTAssertEqual(model.actions, isConfirmed ? [.space(.unlink(project.project))] : [])
        }
    }

    private func press(_ page: ShownPage, cancel: Bool) throws {
        let button = try XCTUnwrap(page.sheetButtons.first { ($0.keyEquivalent == "\u{1b}") == cancel })
        button.performClick(nil)
    }

    func testAMadeTaskOpens() async throws {
        let made = MailSpaceMadeTask(
            item: MailSpaceItem(kind: .task, spaceId: "s", itemId: "k"), name: "Call", spaceName: "Cottage"
        )
        let model = ScriptedMailThreadScreenModel(state: state(MailThreadSpaceState(madeTask: made)))
        let page = try await shown(model)
        defer { page.close() }
        page.press(MacMailIdentifiers.spaceTaskMade)
        await page.until { !model.actions.isEmpty }
        XCTAssertEqual(model.actions.last, .open(.inSpace(made.item)))
    }

    func testThePickerSaysThatItLoadsFailedOrHasNothing() async throws {
        for (picker, expected) in [
            (MailSpacePicker(projectsPhase: .loading), []),
            (MailSpacePicker(projectsPhase: .failed), [MacMailIdentifiers.spacePickerRetry]),
            (MailSpacePicker(projectsPhase: .ready, failure: MailSpaceFailure(kind: .rejected, refusal: .notOwner)),
             [MacMailIdentifiers.spaceFailure])
        ] as [(MailSpacePicker, [String])] {
            var sent: [MailThreadAction] = []
            let view = MailProjectPicker(picker: picker, links: [], isWriting: false) { sent.append($0) }
            let page = try ShownPage(AnyView(view))
            defer { page.close() }
            await page.until { page.identifiers().contains(MacMailIdentifiers.spacePicker) }
            let identifiers = page.identifiers()
            for identifier in [MacMailIdentifiers.spacePickerRetry, MacMailIdentifiers.spaceFailure] {
                XCTAssertEqual(identifiers.contains(identifier), expected.contains(identifier), identifier)
            }
            page.press(MacMailIdentifiers.spacePickerRetry)
            XCTAssertEqual(sent, expected == [MacMailIdentifiers.spacePickerRetry] ? [.space(.retryProjects)] : [])
        }
    }

    func testAFailedTaskKeepsItsFormAndSaysWhy() async throws {
        let form = MailSpaceTaskForm(
            project: link("p1"), suggestedName: "Call",
            failure: MailSpaceFailure(kind: .rejected, refusal: .notOwner)
        )
        var sent: [MailThreadAction] = []
        let page = try ShownPage(AnyView(MailProjectTaskForm(form: form, isCreating: false) { sent.append($0) }))
        defer { page.close() }
        await page.until { page.identifiers().contains(MacMailIdentifiers.spaceTaskForm) }
        XCTAssertTrue(page.identifiers().contains(MacMailIdentifiers.spaceFailure))
        page.press(MacMailIdentifiers.spaceTaskCreate)
        XCTAssertEqual(sent, [.space(.createTask(name: "Call", day: nil))])
    }

    func testTheQuestionNamesTheProjectAndCountsWhatWillBeSeen() {
        let asked = MailShareQuestion(project: link("p1"))
        let counted = MailShareQuestion(
            project: link("p1"),
            preview: MailSharePreview(messages: 2, attachments: 0, attachmentBytes: 0, attachmentsKnown: false)
        )
        XCTAssertTrue(asked.title.contains("p1"))
        XCTAssertEqual(counted.message.split(separator: "\n").count, asked.message.split(separator: "\n").count + 2)
    }

    func testWhatIsOpenedInASharedProjectNamesItsTenant() async throws {
        let model = ScriptedMailThreadScreenModel(state: state(MailThreadSpaceState()))
        let page = try await shown(model)
        defer { page.close() }
        let opened: [(MailSpaceItemKind, String, MacDestination)] = [
            (.project, "p", .project(id: "p", spaceId: "s")),
            (.task, "k", .item(kind: .task, id: "k", spaceId: "s")),
            (.file, "f", .collectionItem(id: "f", databaseKey: "files", spaceId: "s"))
        ]
        await page.check(model, opened.map { kind, id, destination in
            (MailThreadEffect.openInSpace(MailSpaceItem(kind: kind, spaceId: "s", itemId: id)),
             RecordingMacNavigator.Call.open(destination, destination.naturalDisposition))
        })
    }

    private func link(_ projectId: String, usable: Bool = true) -> MailSpaceProjectView {
        MailSpaceProjectView(
            project: MailSpaceProjectRef(spaceId: "s", projectId: projectId),
            phase: usable ? .ready : .unavailable, usable: usable, projectName: projectId, spaceName: "Cottage"
        )
    }

    private func state(_ space: MailThreadSpaceState, messages: [MailMessageItem] = []) -> MailThreadState {
        MailThreadState(phase: .content, messages: messages, space: space)
    }

    private func shown(_ space: MailThreadSpaceState) async throws -> ShownPage {
        try await shown(ScriptedMailThreadScreenModel(state: state(space)))
    }

    private func shown(_ model: ScriptedMailThreadScreenModel) async throws -> ShownPage {
        let view = MailConversationView(store: MailThreadStore(model), drafts: []) {}
        let page = try ShownPage(AnyView(view))
        await page.until { page.identifiers().contains(MacMailIdentifiers.thread) }
        return page
    }

    // MARK: - Signals
    func testEveryChangeOfASignalBeingTypedIsSentAlsoOneBackToTheTextBefore() {
        let model = ScriptedProjectMailSignalsScreenModel(state: ProjectMailSignalsState())
        let input = MailSignalsStore(model).input(.domains)
        input.wrappedValue = "x"
        input.wrappedValue = ""
        XCTAssertEqual(model.actions, [.editInput(.domains, text: "x"), .editInput(.domains, text: "")])
    }
}
