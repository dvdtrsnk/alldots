import SharedSDK
import XCTest

@testable import CoreKit

/// Checks the mappings of what the Mac app adds to the mail screens: HTML bodies, drafts of a thread, changes of
/// several threads and the files and drafts of the editor.
final class MailMacMappingTests: XCTestCase {

    // MARK: - Thread
    @MainActor
    func testAMessageMapsItsHTMLCopiesAndWhereItsImagesAre() {
        let phases: [(SharedSDK.MailRemoteImages, CoreKit.MailRemoteImages)] = [
            (.none, .none), (.blocked, .blocked), (.loading, .loading), (.shown, .shown), (.failed, .failed)
        ]
        for (kotlin, swift) in phases {
            let message = messageItem(bodyHtml: "<p>Ahoj</p>", remoteImages: kotlin)
            let state = SharedMailThreadScreenModel.state(threadState(.content, messages: [message]))
            XCTAssertEqual(state.messages.first?.remoteImages, swift)
            XCTAssertEqual(state.messages.first?.bodyHtml, "<p>Ahoj</p>")
            XCTAssertEqual(state.messages.first?.ccNames, ["Jana"])
        }
        let plain = SharedMailThreadScreenModel.state(threadState(.content, messages: [messageItem()]))
        XCTAssertNil(plain.messages.first?.bodyHtml)
    }

    @MainActor
    func testTheOtherDraftsOfAThreadMap() {
        XCTAssertEqual(
            SharedMailThreadScreenModel.state(threadState(.content)).otherDrafts,
            [CoreKit.MailThreadDraft(id: "d2", date: "2026-10-21T08:00:00Z", toNames: ["Petr"], preview: "Děkuji")]
        )
    }

    @MainActor
    func testTheThreadActionsMap() throws {
        for wanted in [true, false] {
            let body = try XCTUnwrap(
                SharedMailThreadScreenModel.action(.loadBody(emailId: "e1", remoteImages: wanted))
                    as? SharedSDK.MailThreadActionLoadBody
            )
            XCTAssertEqual(body.emailId, "e1")
            XCTAssertEqual(body.remoteImages, wanted)
        }
        let draft = try XCTUnwrap(
            SharedMailThreadScreenModel.action(.showDraft(draftId: "d1")) as? SharedSDK.MailThreadActionShowDraft
        )
        XCTAssertEqual(draft.draftId, "d1")
        XCTAssertTrue(SharedMailThreadScreenModel.action(.reload) is SharedSDK.MailThreadActionReload)
        XCTAssertTrue(SharedMailThreadScreenModel.action(.markUnread) is SharedSDK.MailThreadActionMarkUnread)
    }

    // MARK: - Drafts
    @MainActor
    func testTheUnsentDraftsMap() throws {
        let item = SharedSDK.MailDraftItem(
            id: "d1", mailboxId: "m1", threadId: "t1", subject: "S", recipients: ["Petr"], preview: "Text",
            updatedAt: "2026-12-21T10:00:00Z", hasAttachment: true, bySemp: true
        )
        let state = { (phase: SharedSDK.MailDraftsPhase, failure: SharedSDK.FailureKind?) in
            SharedMailDraftsScreenModel.state(
                SharedSDK.MailDraftsState(phase: phase, failure: failure, drafts: [item], actionFailed: true)
            )
        }
        XCTAssertEqual(state(.loading, nil).phase, .loading)
        XCTAssertEqual(state(.error, .unavailable).phase, .failure(.unavailable))
        XCTAssertEqual(state(.content, nil), CoreKit.MailDraftsState(
            phase: .content,
            drafts: [
                CoreKit.MailDraftItem(
                    id: "d1", mailboxId: "m1", threadId: "t1", subject: "S", recipients: ["Petr"], preview: "Text",
                    updatedAt: "2026-12-21T10:00:00Z", hasAttachment: true, bySemp: true
                )
            ],
            actionFailed: true
        ))
        XCTAssertTrue(SharedMailDraftsScreenModel.action(.retry) is SharedSDK.MailDraftsActionRetry)
        XCTAssertTrue(SharedMailDraftsScreenModel.action(.refresh) is SharedSDK.MailDraftsActionRefresh)
        XCTAssertTrue(SharedMailDraftsScreenModel.action(.dismissFailure) is SharedSDK.MailDraftsActionDismissFailure)
        let discard = try XCTUnwrap(
            SharedMailDraftsScreenModel.action(.discard(draftId: "d1")) as? SharedSDK.MailDraftsActionDiscard
        )
        XCTAssertEqual(discard.draftId, "d1")
    }

    @MainActor
    func testReleasingTheListOfDraftsClosesItsViewModel() {
        let factory = SharedScreenModelFactory(
            sessionStore: .memory,
            deviceServices: SharedDeviceNotifications(sessionStore: .memory).deviceServices
        )
        var model = factory.makeMailDrafts() as? SharedMailDraftsScreenModel
        let viewModel = model?.viewModel
        XCTAssertEqual(viewModel?.isClosed, false)
        model = nil
        XCTAssertEqual(viewModel?.isClosed, true)
    }

    // MARK: - Threads
    @MainActor
    func testTheChangesOfSeveralThreadsMap() throws {
        let read = try XCTUnwrap(
            SharedMailThreadsScreenModel.action(.setRead(threadIds: ["a", "b"], true))
                as? SharedSDK.MailThreadsActionSetRead
        )
        XCTAssertEqual(read.threadIds, ["a", "b"])
        XCTAssertTrue(read.read)
        let flag = try XCTUnwrap(
            SharedMailThreadsScreenModel.action(.setFlagged(threadIds: ["a"], true))
                as? SharedSDK.MailThreadsActionSetFlagged
        )
        XCTAssertEqual(flag.threadIds, ["a"])
        XCTAssertTrue(flag.flagged)
        let moves: [(CoreKit.MailThreadMove, SharedSDK.MailThreadMove)] = [
            (.archive, .archive), (.trash, .trash), (.restore, .restore)
        ]
        for (swift, kotlin) in moves {
            let move = try XCTUnwrap(
                SharedMailThreadsScreenModel.action(.move(threadIds: ["a"], swift)) as? SharedSDK.MailThreadsActionMove
            )
            XCTAssertEqual(move.threadIds, ["a"])
            XCTAssertEqual(move.to, kotlin)
        }
    }

    // MARK: - Compose
    @MainActor
    func testTheFilesTheBlindCopiesAndTheSaveOfAMessageMap() {
        let files: [(SharedSDK.MailComposeAttachmentPhase, CoreKit.MailComposeAttachmentPhase)] = [
            (.uploading, .uploading), (.ready, .ready), (.failed, .failed)
        ]
        for (kotlin, swift) in files {
            let file = SharedSDK.MailComposeAttachment(
                id: "1", filename: "a.pdf", byteSize: 9, phase: kotlin, failure: .rejected, refusal: .attachmentTooLarge
            )
            let state = SharedMailComposeScreenModel.state(composeState(.editing, attachments: [file]))
            XCTAssertEqual(state.attachments, [
                CoreKit.MailComposeAttachment(
                    id: "1", filename: "a.pdf", byteSize: 9, phase: swift, failure: .rejected,
                    refusal: .attachmentTooLarge
                )
            ])
        }
        let saves: [(SharedSDK.MailDraftSavePhase, CoreKit.MailDraftSavePhase)] = [
            (.idle, .idle), (.saving, .saving), (.saved, .saved), (.failed, .failed)
        ]
        for (kotlin, swift) in saves {
            let state = SharedMailComposeScreenModel.state(composeState(.editing, savePhase: kotlin))
            XCTAssertEqual(state.savePhase, swift)
            XCTAssertEqual(state.saveFailure, .unavailable)
            XCTAssertEqual(state.saveRefusal, .draftsFolderMissing)
            XCTAssertEqual(state.bccRecipients, [CoreKit.MailRecipient(name: "", address: "b@x.cz")])
        }
    }

    @MainActor
    func testTheActionsOfFilesDraftsAndHeadersMap() throws {
        let file = CoreKit.MailComposeFile(filename: "a.txt", mimeType: "text/plain", content: Data("obsah".utf8))
        let attach = try XCTUnwrap(
            SharedMailComposeScreenModel.action(.attachFiles([file], subject: "S", body: "B"))
                as? SharedSDK.MailComposeActionAttachFiles
        )
        XCTAssertEqual([attach.subject, attach.body], ["S", "B"])
        XCTAssertEqual(attach.files.first?.filename, "a.txt")
        XCTAssertEqual(attach.files.first?.mimeType, "text/plain")
        XCTAssertEqual(attach.files.first?.base64, "b2JzYWg=")
        XCTAssertTrue(SharedMailComposeScreenModel.action(.discard) is SharedSDK.MailComposeActionDiscard)
        let remove = try XCTUnwrap(
            SharedMailComposeScreenModel.action(.removeAttachment(id: "1"))
                as? SharedSDK.MailComposeActionRemoveAttachment
        )
        XCTAssertEqual(remove.id, "1")
        let save = try XCTUnwrap(
            SharedMailComposeScreenModel.action(.saveDraft(subject: "S", body: "B", close: true))
                as? SharedSDK.MailComposeActionSaveDraft
        )
        XCTAssertEqual([save.subject, save.body], ["S", "B"])
        XCTAssertTrue(save.close)
        let fields: [(CoreKit.MailRecipientField, SharedSDK.MailRecipientField)] = [
            (.primary, .to), (.copy, .cc), (.blindCopy, .bcc)
        ]
        for (swift, kotlin) in fields {
            let typed = try XCTUnwrap(
                SharedMailComposeScreenModel.action(.addAddress("a@x.cz", field: swift))
                    as? SharedSDK.MailComposeActionAddAddress
            )
            XCTAssertEqual(typed.field, kotlin)
        }
    }
}
