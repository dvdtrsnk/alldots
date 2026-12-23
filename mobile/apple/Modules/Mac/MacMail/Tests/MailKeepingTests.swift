import CoreKit
import MacKit
@testable import MacMail
import XCTest

/// A message whose editor went away before it was ready: nobody hands the states of its model over.
@MainActor
final class MailKeepingTests: XCTestCase {

    // MARK: - Properties
    private let model = ScriptedMailComposeScreenModel(state: MailComposeState())
    private let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    private var url: URL { folder.appending(path: "a.txt") }
    private let file = MailComposeFile(filename: "a.txt", mimeType: "text/plain", content: Data("a".utf8))
    private let editing = MailComposeState(
        phase: .editing, senderId: "m1", initialSubject: "Re: Nabídka", initialBody: "> citace"
    )

    override func setUp() async throws {
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try file.content.write(to: url)
    }

    override func tearDown() async throws { try FileManager.default.removeItem(at: folder) }

    private func composition(_ start: MailComposeStart = .new, letter: MailLetter = MailLetter()) -> MailComposition {
        let models = ScriptedScreenModelFactory()
        models.mailCompose = { [model] _ in model }
        return MailComposition(start: start, letter: letter, models: models)
    }

    private func isSaved() -> Bool {
        model.actions.contains { if case .saveDraft = $0 { true } else { false } }
    }

    private func waitForSave() async throws { try await wait { isSaved() } }

    private func wait(until condition: () -> Bool) async throws {
        for _ in 0..<500 where !condition() { try await Task.sleep(for: .milliseconds(5)) }
        XCTAssertTrue(condition())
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
        composition.attach(.files([url]))
        try await wait { !composition.isReading }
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

    func testAFileAloneIsSomethingToLoseWhileItIsReadAndAfter() async throws {
        let composition = composition()
        XCTAssertFalse(composition.losesWriting)
        composition.attach(.files([url]))
        XCTAssertTrue(composition.isReading && composition.losesWriting)
        try await wait { !composition.isReading }
        XCTAssertTrue(composition.losesWriting)
    }

    func testAMessageLeftWhileItsFilesAreReadIsKeptWithThemUnlessOneIsMissing() async throws {
        for (urls, isKept) in [([url], true), ([url, folder], false)] {
            for closes in [true, false] {
                // The shared layer has taken a save by the time the action returns; here it is one that went through.
                let state = MailComposeState(
                    phase: .editing, senderId: "m1", savePhase: closes ? .idle : .saved
                )
                let model = ScriptedMailComposeScreenModel(state: state)
                let models = ScriptedScreenModelFactory()
                models.mailCompose = { _ in model }
                let composition = MailComposition(start: .new, models: models)
                composition.text = "Ahoj"
                composition.attach(.files(urls))
                let kept = Task { closes ? await composition.keep() : await composition.saveToDrafts() }
                let saved: [MailComposeAction] = [
                    .attachFiles([file], subject: "", body: "Ahoj"),
                    .saveDraft(subject: "", body: "Ahoj", close: closes)
                ]
                if isKept {
                    try await wait { model.actions.count == saved.count }
                    if closes { model.emit(.close) }
                }
                let result = await kept.value
                XCTAssertEqual(result, isKept)
                XCTAssertEqual(model.actions, isKept ? saved : [saved[0]])
            }
        }
    }

    func testFilesGivenOneAfterTheOtherKeepTheirOrderAndTheirProblem() async throws {
        model.publish(MailComposeState(phase: .editing, senderId: "m1"))
        let composition = composition()
        composition.attach(.files([url, folder]))
        composition.attach(.picture(Data([1]), isPNG: true))
        try await wait { !composition.isReading }
        XCTAssertEqual(composition.fileProblem, .unreadable)
        let picture = MailComposeFile(
            filename: mailText("mail.compose.picture") + ".png", mimeType: "image/png", content: Data([1])
        )
        XCTAssertEqual(model.actions, [
            .attachFiles([file], subject: "", body: ""), .attachFiles([picture], subject: "", body: "")
        ])
    }

    func testAMessageThatEndedTakesNoFileThatIsReadLater() async throws {
        model.publish(MailComposeState(phase: .editing, senderId: "m1"))
        let composition = composition()
        composition.attach(.files([url]))
        composition.finish()
        try await wait { !composition.isReading }
        XCTAssertEqual(model.actions, [])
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
