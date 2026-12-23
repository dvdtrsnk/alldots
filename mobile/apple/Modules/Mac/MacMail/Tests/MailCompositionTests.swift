import CoreKit
import MacKit
@testable import MacMail
import XCTest

@MainActor
final class MailCompositionTests: XCTestCase {

    // MARK: - Properties
    private let model = ScriptedMailComposeScreenModel(state: MailComposeState())
    private var observation: Task<Void, Never>?

    override func tearDown() { observation?.cancel() }

    private let editing = MailComposeState(
        phase: .editing, senderId: "m1", toRecipients: [MailRecipient(name: "Petr", address: "p@x.cz")],
        initialSubject: "Re: Nabídka", initialBody: "> citace"
    )

    private func composition(
        _ state: MailComposeState,
        start: MailComposeStart = .new
    ) async -> MailComposition {
        let models = ScriptedScreenModelFactory()
        models.mailCompose = { [model] _ in model }
        let composition = MailComposition(start: start, models: models)
        observation = Task { await composition.store.observe() }
        while model.observations == 0 { await Task.yield() }
        await publish(state, to: composition)
        return composition
    }

    private func publish(_ state: MailComposeState, to composition: MailComposition) async {
        model.publish(state)
        for _ in 0..<1000 where composition.state != state { await Task.yield() }
        XCTAssertEqual(composition.state, state)
    }

    // MARK: - Writing
    func testTheDraftFillsTheFieldsOnceAndAnUntouchedOneLosesNothing() async {
        let composition = await composition(editing, start: .draft(draftId: "d1"))
        XCTAssertEqual([composition.subject, composition.text], ["Re: Nabídka", "> citace"])
        XCTAssertFalse(composition.losesWriting)
        composition.text = "Ahoj"
        var later = editing
        later.suggestions = [MailSuggestion(name: "A", address: "a@x.cz", relationship: nil)]
        await publish(later, to: composition)
        XCTAssertEqual(composition.text, "Ahoj")
        XCTAssertTrue(composition.losesWriting)
    }

    func testABlankMessageIsWrittenWhileTheAccountsAreReadAndItsRecipientsWait() async {
        let composition = await composition(MailComposeState())
        XCTAssertTrue(composition.isSeeded)
        composition.typed[.primary] = "a@x.cz"
        composition.text = "Ahoj"
        XCTAssertFalse(composition.commit(.primary))
        XCTAssertFalse(composition.canSend)
        XCTAssertEqual(model.actions, [])
        await publish(MailComposeState(phase: .editing, senderId: "m1"), to: composition)
        XCTAssertEqual(composition.text, "Ahoj")
        composition.send()
        XCTAssertEqual(model.actions, [.addAddress("a@x.cz", field: .primary), .send(subject: "", body: "Ahoj")])
    }

    func testALinkFillsTheMessageAndItsRecipientsComeWithTheAccounts() {
        let models = ScriptedScreenModelFactory()
        models.mailCompose = { [model] _ in model }
        model.publish(editing)
        let letter = MailLetter(recipients: ["a@x.cz"], copies: ["c@x.cz"], subject: "S", body: "B")
        let composition = MailComposition(start: .new, letter: letter, models: models)
        XCTAssertEqual([composition.subject, composition.text], ["S", "B"])
        XCTAssertTrue(composition.losesWriting)
        XCTAssertEqual(model.actions, [.addAddress("a@x.cz", field: .primary), .addAddress("c@x.cz", field: .copy)])
    }

    func testAReplyIsWrittenBeforeItsQuoteComesAndAForwardIsNot() async {
        let reply = MailComposeStart.reply(sourceEmailId: "e1", mailboxId: "m1", mode: .replyAll)
        let composition = await composition(MailComposeState(), start: reply)
        XCTAssertTrue(composition.isWritable)
        XCTAssertFalse(composition.losesWriting)
        composition.text = "Ahoj"
        XCTAssertTrue(composition.losesWriting)
        await publish(editing, to: composition)
        XCTAssertEqual([composition.subject, composition.text], ["Re: Nabídka", "Ahoj> citace"])
        XCTAssertTrue(composition.losesWriting)
        let forward = MailComposeStart.reply(sourceEmailId: "e1", mailboxId: "m1", mode: .forward)
        XCTAssertFalse(MailComposition(start: forward, models: ScriptedScreenModelFactory()).isWritable)
    }

    func testWhatIsTypedWhileASaveIsUnderWayIsStillUnsaved() async {
        let composition = await composition(editing, start: .draft(draftId: "d1"))
        composition.text = "A"
        composition.save()
        composition.text = "AB"
        var state = editing
        state.savePhase = .saving
        await publish(state, to: composition)
        state.savePhase = .saved
        await publish(state, to: composition)
        XCTAssertTrue(composition.losesWriting)
        XCTAssertTrue(composition.isInDrafts)
        composition.text = "A"
        XCTAssertFalse(composition.losesWriting)
    }

    func testARecipientTypedToItsEndIsSentAndHalfOfOneHoldsTheMessageUp() async {
        let composition = await composition(editing, start: .draft(draftId: "d1"))
        composition.typed[.copy] = "b@x.cz"
        XCTAssertTrue(composition.losesWriting)
        composition.send()
        XCTAssertEqual(model.actions, [
            .addAddress("b@x.cz", field: .copy), .send(subject: "Re: Nabídka", body: "> citace")
        ])
        composition.typed[.blindCopy] = "c@"
        composition.send()
        XCTAssertEqual(model.actions.last, .addAddress("c@", field: .blindCopy))
        XCTAssertEqual(composition.typed[.blindCopy], "c@")
    }

    // MARK: - The end of the app or the session
    func testAMessageInAPageIsSavedBeforeTheEnd() async {
        let work = MacOpenWork()
        let windows = MailComposeWindows(openWork: work)
        var state = editing
        state.savePhase = .saved
        let composition = windows.following(await composition(state, start: .draft(draftId: "d1")))
        XCTAssertFalse(work.hasWork)
        composition.text = "Ahoj"
        XCTAssertTrue(work.hasWork)
        let isSaved = await work.finish()
        XCTAssertTrue(isSaved)
        XCTAssertEqual(model.actions, [.saveDraft(subject: "Re: Nabídka", body: "Ahoj", close: false)])
    }

    func testAMessageOnItsWayOutIsWaitedForBeforeTheEnd() async {
        var state = editing
        state.sendPhase = .sending
        let composition = await composition(state, start: .draft(draftId: "d1"))
        composition.text = "Ahoj"
        let saving = Task { await composition.saveToDrafts() }
        try? await Task.sleep(for: .milliseconds(100))
        XCTAssertEqual(model.actions, [])
        state.sendPhase = .sent
        model.publish(state)
        let isSaved = await saving.value
        XCTAssertTrue(isSaved)
        XCTAssertEqual(model.actions, [])
    }

    func testAMessageDoesNotComeBackAfterTheSession() async {
        let work = MacOpenWork()
        let windows = MailComposeWindows(openWork: work)
        let composition = windows.following(await composition(editing, start: .draft(draftId: "d1")))
        composition.text = "Ahoj"
        work.sessionEnded()
        // Its page goes away only after the session ended.
        windows.keep(composition)
        XCTAssertFalse(work.hasWork)
        XCTAssertTrue(composition.isFinished)
        try? await Task.sleep(for: .milliseconds(100))
        XCTAssertEqual(model.actions, [])
        XCTAssertFalse(NSApp.windows.contains { $0.delegate === windows })
    }

    // MARK: - Keeping
    private func keeping(_ composition: MailComposition, then act: () async -> Void) async -> Bool {
        let kept = Task { await composition.keep() }
        for _ in 0..<1000 where model.actions.isEmpty { try? await Task.sleep(for: .milliseconds(2)) }
        await act()
        return await kept.value
    }

    func testAMessageWhosePlaceWentAwayIsSavedToTheDrafts() async {
        let composition = await composition(editing, start: .draft(draftId: "d1"))
        composition.text = "Ahoj"
        let isKept = await keeping(composition) { model.emit(.close) }
        XCTAssertEqual(model.actions, [.saveDraft(subject: "Re: Nabídka", body: "Ahoj", close: true)])
        XCTAssertTrue(isKept)
        XCTAssertTrue(composition.isFinished)
    }

    func testAMessageThatCouldNotBeSavedIsNotKept() async {
        let composition = await composition(editing, start: .draft(draftId: "d1"))
        composition.text = "Ahoj"
        var failed = editing
        failed.savePhase = .failed
        let isKept = await keeping(composition) { model.publish(failed) }
        XCTAssertFalse(isKept)
        XCTAssertFalse(composition.isFinished)
        XCTAssertTrue(composition.losesWriting)
    }

    func testAnUntouchedMessageIsLeft() async {
        let composition = await composition(editing, start: .draft(draftId: "d1"))
        let isKept = await keeping(composition) { model.emit(.close) }
        XCTAssertTrue(isKept)
        XCTAssertEqual(model.actions, [.cancel])
    }

    func testAMessageThatIsBeingSentIsNotSavedToo() async {
        let composition = await composition(editing, start: .draft(draftId: "d1"))
        composition.text = "Ahoj"
        var state = editing
        state.sendPhase = .sending
        await publish(state, to: composition)
        let kept = Task { await composition.keep() }
        try? await Task.sleep(for: .milliseconds(100))
        state.sendPhase = .sent
        model.publish(state)
        let isKept = await kept.value
        XCTAssertTrue(isKept)
        XCTAssertEqual(model.actions, [])
    }
}
