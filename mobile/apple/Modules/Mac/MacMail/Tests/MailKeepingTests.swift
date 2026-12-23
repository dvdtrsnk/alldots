import CoreKit
import MacKit
@testable import MacMail
import XCTest

/// A message whose editor went away before it was ready: nobody hands the states of its model over.
@MainActor
final class MailKeepingTests: XCTestCase {

    // MARK: - Properties
    private let model = ScriptedMailComposeScreenModel(state: MailComposeState())
    private let file = MailComposeFile(filename: "a.txt", mimeType: "text/plain", content: Data("a".utf8))
    private let editing = MailComposeState(
        phase: .editing, senderId: "m1", initialSubject: "Re: Nabídka", initialBody: "> citace"
    )

    private func composition(_ start: MailComposeStart = .new, letter: MailLetter = MailLetter()) -> MailComposition {
        let models = ScriptedScreenModelFactory()
        models.mailCompose = { [model] _ in model }
        return MailComposition(start: start, letter: letter, models: models)
    }

    private func isSaved() -> Bool {
        model.actions.contains { if case .saveDraft = $0 { true } else { false } }
    }

    private func waitForSave() async throws {
        for _ in 0..<500 where !isSaved() { try await Task.sleep(for: .milliseconds(5)) }
        XCTAssertTrue(isSaved())
    }

    // MARK: - Tests
    func testAReplyLeftBeforeItsQuoteCameIsKeptWithIt() async throws {
        let composition = composition(.reply(sourceEmailId: "e1", mailboxId: "m1", mode: .reply))
        composition.text = "Ahoj"
        let kept = Task { await composition.keep() }
        try await Task.sleep(for: .milliseconds(60))
        model.publish(editing)
        try await waitForSave()
        model.emit(.close)
        let isKept = await kept.value
        XCTAssertTrue(isKept)
        XCTAssertEqual(model.actions, [.saveDraft(subject: "Re: Nabídka", body: "Ahoj> citace", close: true)])
    }

    func testAReplySavedBeforeTheEndHasItsQuote() async throws {
        let composition = composition(.reply(sourceEmailId: "e1", mailboxId: "m1", mode: .reply))
        composition.text = "Ahoj"
        let saved = Task { await composition.saveToDrafts() }
        try await Task.sleep(for: .milliseconds(60))
        model.publish(editing)
        try await waitForSave()
        _ = await saved.value
        XCTAssertEqual(model.actions, [.saveDraft(subject: "Re: Nabídka", body: "Ahoj> citace", close: false)])
    }

    func testALetterLeftBeforeTheAccountsCameKeepsItsPeopleAndFiles() async throws {
        let composition = composition(letter: MailLetter(recipients: ["a@x.cz"], subject: "S"))
        composition.attach(MailReadFiles(files: [file]))
        XCTAssertEqual(model.actions, [], "The shared layer takes no file without an account")
        let kept = Task { await composition.keep() }
        try await Task.sleep(for: .milliseconds(60))
        model.publish(MailComposeState(phase: .editing, senderId: "m1"))
        try await waitForSave()
        model.emit(.close)
        _ = await kept.value
        XCTAssertEqual(model.actions, [
            .addAddress("a@x.cz", field: .primary), .attachFiles([file], subject: "S", body: ""),
            .saveDraft(subject: "S", body: "", close: true)
        ])
    }

    func testAFileAloneIsSomethingToLose() {
        let composition = composition()
        XCTAssertFalse(composition.losesWriting)
        composition.attach(MailReadFiles(files: [file]))
        XCTAssertTrue(composition.losesWriting)
    }

    func testAMessageIsKeptOnlyWithTheFileThatIsOnItsWay() async throws {
        for (phase, isInDraft) in [(MailComposeAttachmentPhase.failed, false), (.ready, true)] {
            func state(_ phase: MailComposeAttachmentPhase) -> MailComposeState {
                let attachment = MailComposeAttachment(id: "f", filename: "a.txt", byteSize: 1, phase: phase)
                return MailComposeState(phase: .editing, senderId: "m1", attachments: [attachment])
            }
            model.publish(state(.uploading))
            let composition = composition()
            composition.text = "Ahoj"
            let kept = Task { await composition.keep() }
            try await Task.sleep(for: .milliseconds(100))
            XCTAssertFalse(isSaved())
            model.publish(state(phase))
            if isInDraft {
                try await waitForSave()
                model.emit(.close)
            }
            let isKept = await kept.value
            XCTAssertEqual(isKept, isInDraft)
            XCTAssertEqual(isSaved(), isInDraft)
        }
    }
}
