import CoreKit
import MacKit
@testable import MacSemp
import XCTest

@MainActor
final class SempInstructionsWorkTests: XCTestCase {

    // MARK: - Fixtures
    private let openWork = MacOpenWork()

    private func model() -> ScriptedSempProjectAgentScreenModel {
        ScriptedSempProjectAgentScreenModel(state: state(.idle))
    }

    /// A page on which "Help" was written, but could not be saved.
    private func failedPage(_ model: ScriptedSempProjectAgentScreenModel) -> SempInstructionsWork.Page {
        let page = SempInstructionsWork.Page(projectId: "p1", spaceId: nil, model)
        page.write("Help", in: .purpose, over: "")
        page.flush()
        model.publish(state(.failed, purpose: "Help", isUnsaved: true))
        return page
    }

    private func state(
        _ saveState: SempSaveState,
        purpose: String = "",
        isUnsaved: Bool = false,
        refused: [SempSection: String] = [:]
    ) -> SempProjectAgentState {
        SempProjectAgentState(
            phase: .ready,
            sections: SempSections(purpose: purpose, allowed: "", notAllowed: "", general: ""),
            saveState: saveState,
            hasUnsavedInstructions: isUnsaved,
            refusedInstructions: refused
        )
    }

    private func waitUntil(_ condition: () -> Bool) async {
        for _ in 0..<200 where !condition() { try? await Task.sleep(for: .milliseconds(10)) }
    }

    // MARK: - Shared projects
    func testAKeptPageComesBackForItsOwnTenantOnly() {
        let work = SempInstructionsWork(openWork: openWork) { _ in true }
        let page = failedPage(model())
        work.open(page)
        work.close(page)
        for spaceId in ["s", "other"] {
            XCTAssertFalse(work.page(projectId: "p1", spaceId: spaceId) { model() } === page, spaceId)
        }
        XCTAssertFalse(work.page(projectId: "p2", spaceId: nil) { model() } === page)
        XCTAssertTrue(work.page(projectId: "p1", spaceId: nil) { model() } === page)
    }

    // MARK: - Quitting
    func testQuittingSavesTheLastWordsAndEndsWithoutAsking() async {
        let model = model()
        let page = SempInstructionsWork.Page(projectId: "p1", spaceId: nil, model)
        let work = SempInstructionsWork(openWork: openWork) { _ in
            XCTFail("Everything was saved")
            return false
        }
        work.open(page)
        XCTAssertFalse(openWork.hasWork)
        page.write("Help", in: .purpose, over: "")
        XCTAssertTrue(openWork.hasWork)
        model.publish(state(.saving, isUnsaved: true))
        Task {
            try? await Task.sleep(for: .milliseconds(100))
            model.publish(state(.saved))
        }

        let mayQuit = await openWork.finish()

        XCTAssertTrue(mayQuit)
        XCTAssertEqual(model.actions, [.saveSection(.purpose, from: "", text: "Help")])
        XCTAssertFalse(openWork.hasWork)
    }

    func testAFailedSaveIsTriedOnceMoreAndThenAsks() async {
        for leaves in [true, false] {
            let openWork = MacOpenWork()
            let model = model()
            let work = SempInstructionsWork(openWork: openWork) { _ in leaves }
            work.open(failedPage(model))
            XCTAssertTrue(openWork.hasWork, "The words were handed over, but the server does not have them")

            let mayQuit = await openWork.finish()

            XCTAssertEqual(mayQuit, leaves)
            XCTAssertEqual(model.actions, [.saveSection(.purpose, from: "", text: "Help"), .retrySave])
        }
    }

    func testWordsThatNewerInstructionsTookThePlaceOfAreAskedAboutAndNotSentOverThem() async {
        for leaves in [true, false] {
            let openWork = MacOpenWork()
            let model = model()
            let page = SempInstructionsWork.Page(projectId: "p1", spaceId: nil, model)
            let work = SempInstructionsWork(openWork: openWork) { _ in leaves }
            work.open(page)
            page.write("Mine", in: .purpose, over: "")
            page.flush()
            model.publish(state(.conflict, purpose: "Theirs", refused: [.purpose: "Mine"]))
            XCTAssertTrue(openWork.hasWork)
            XCTAssertEqual(page.written(in: .purpose), "Mine")

            let mayQuit = await openWork.finish()
            XCTAssertEqual(mayQuit, leaves)
            XCTAssertEqual(model.actions, [.saveSection(.purpose, from: "", text: "Mine")])

            model.publish(state(.conflict, purpose: "Theirs"))
            XCTAssertFalse(openWork.hasWork, "The field took the newer text, so nothing of the person's is left in it")
        }
    }

    func testWhatIsNotHandedOverYetIsWorkInEveryState() {
        let model = model()
        let page = SempInstructionsWork.Page(projectId: "p1", spaceId: nil, model)
        model.publish(state(.saved))
        XCTAssertFalse(page.hasUnsaved)
        page.write("Rule", in: .general, over: "")
        XCTAssertTrue(page.hasUnsaved)
        XCTAssertEqual(page.written(in: .general), "Rule")
        XCTAssertNil(page.written(in: .purpose))
    }

    func testAnAnsweredFindingDoesNotHideTheWordsThatCouldNotBeSaved() {
        let model = model()
        let page = failedPage(model)
        model.publish(state(.saved, purpose: "Help", isUnsaved: true))
        XCTAssertTrue(page.hasUnsaved)
        page.flushAll()
        XCTAssertEqual(model.actions.last, .retrySave)
    }

    func testAFailedAnswerAboutAFindingIsNoWork() {
        let model = model()
        let page = SempInstructionsWork.Page(projectId: "p1", spaceId: nil, model)
        model.publish(state(.failed))
        XCTAssertFalse(page.hasUnsaved)
    }

    func testTheQuestionKnowsWhetherThePersonSignsOut() async {
        var asked: [Bool] = []
        let work = SempInstructionsWork(openWork: openWork) { signsOut in
            asked.append(signsOut)
            return true
        }
        work.open(failedPage(model()))
        _ = await openWork.finish()
        await openWork.signOut {}.value
        XCTAssertEqual(asked, [false, true])
    }

    // MARK: - Closing
    func testAClosedPageGoesOnTryingUntilItsWordsAreSaved() async {
        let model = model()
        let work = SempInstructionsWork(openWork: openWork, pause: .milliseconds(10)) { _ in false }
        let page = failedPage(model)
        work.open(page)
        work.close(page)
        await waitUntil { model.actions.count >= 3 }
        XCTAssertGreaterThanOrEqual(model.actions.count, 3)
        XCTAssertTrue(openWork.hasWork)

        model.publish(state(.saved))
        await waitUntil { !openWork.hasWork }
        XCTAssertFalse(openWork.hasWork)
    }

    func testAPageOpenedAndClosedAgainTriesOnlyOnce() async {
        let model = model()
        let work = SempInstructionsWork(openWork: openWork, pause: .milliseconds(400)) { _ in false }
        let page = failedPage(model)
        work.open(page)
        for _ in 0..<4 {
            work.close(page)
            work.open(page)
        }
        work.close(page)
        let sent = model.actions.count
        try? await Task.sleep(for: .milliseconds(600))
        XCTAssertEqual(model.actions.count, sent + 1)
        openWork.sessionEnded()
    }

    // MARK: - Fields
    func testAFieldTakesANewerTextUnlessAnotherOneIsBeingWritten() {
        let cases = [("Old", false, "New"), ("Old", true, "New"), ("Mine", true, "Mine"), ("Mine", false, "New")]
        for (draft, isFocused, shown) in cases {
            let result = SempSectionEditor.draft(draft, whenTextChanges: "Old", to: "New", isFocused: isFocused)
            XCTAssertEqual(result, shown, "\(draft), \(isFocused)")
        }
    }

    // MARK: - Newer instructions
    func testWordsAreSavedOverTheTextTheyBeganFrom() {
        let model = model()
        let page = SempInstructionsWork.Page(projectId: "p1", spaceId: nil, model)
        model.publish(state(.idle, purpose: "Old"))
        page.write("Mine", in: .purpose, over: "Old")
        page.flush()
        model.publish(state(.saving, purpose: "Mine", isUnsaved: true))
        page.write("Mine too", in: .purpose, over: "Mine")
        page.flush()
        // Newer instructions took the place of the words while the person writes on.
        model.publish(state(.conflict, purpose: "Theirs", refused: [.purpose: "Mine too"]))
        page.write("Mine, all of it", in: .purpose, over: "Mine too")
        page.flush()
        page.write("Mine, and more", in: .purpose, over: "Mine, all of it")
        page.leave(.purpose)
        // The person comes back to the field and changes its words again, knowing of the newer text.
        page.write("Mine again", in: .purpose, over: "Mine, and more")
        page.flush()

        XCTAssertEqual(model.actions, [
            .saveSection(.purpose, from: "Old", text: "Mine"),
            .saveSection(.purpose, from: "Mine", text: "Mine too"),
            .saveSection(.purpose, from: "Mine too", text: "Mine, all of it"),
            .saveSection(.purpose, from: "Mine too", text: "Mine, and more"),
            .saveSection(.purpose, from: "Theirs", text: "Mine again")
        ])
    }

    func testAFieldThatTookTheNewerTextBeginsFromIt() {
        let model = model()
        let page = SempInstructionsWork.Page(projectId: "p1", spaceId: nil, model)
        model.publish(state(.idle, purpose: "New"))
        page.write("New", in: .purpose, over: "Old")
        page.write("New and mine", in: .purpose, over: "New")
        page.flush()
        XCTAssertEqual(model.actions, [.saveSection(.purpose, from: "New", text: "New and mine")])
    }

    func testAClosedPageKeepsTheWordsNewerInstructionsTookThePlaceOfWithoutTryingAgain() async {
        let model = model()
        let work = SempInstructionsWork(openWork: openWork, pause: .milliseconds(10)) { _ in false }
        let page = failedPage(model)
        work.open(page)
        model.publish(state(.conflict, purpose: "Theirs", refused: [.purpose: "Help"]))
        let sent = model.actions
        work.close(page)
        try? await Task.sleep(for: .milliseconds(150))
        XCTAssertEqual(model.actions, sent)
        XCTAssertTrue(openWork.hasWork)

        let mayQuit = await openWork.finish()
        XCTAssertFalse(mayQuit)
        XCTAssertEqual(model.actions, sent)
        let again = work.page(projectId: "p1", spaceId: nil, make: self.model)
        XCTAssertTrue(again === page)
        XCTAssertEqual(again.written(in: .purpose), "Help")
    }

    func testOpeningTheProjectAgainShowsTheUnsavedWords() {
        let work = SempInstructionsWork(openWork: openWork) { _ in false }
        let page = failedPage(model())
        work.open(page)
        XCTAssertFalse(work.page(projectId: "p1", spaceId: nil, make: model) === page, "Two tabs do not share a page")
        work.close(page)

        XCTAssertFalse(work.page(projectId: "p2", spaceId: nil, make: model) === page)
        let again = work.page(projectId: "p1", spaceId: nil, make: model)
        XCTAssertTrue(again === page)
        XCTAssertEqual(again.store.currentState.sections.purpose, "Help")
    }

    func testTheEndOfTheSessionEndsTheTrying() async {
        let model = model()
        let work = SempInstructionsWork(openWork: openWork, pause: .milliseconds(20)) { _ in false }
        let page = failedPage(model)
        work.open(page)
        work.close(page)
        openWork.sessionEnded()
        let tries = model.actions.count
        try? await Task.sleep(for: .milliseconds(150))
        XCTAssertEqual(model.actions.count, tries)
        XCTAssertFalse(openWork.hasWork)
    }
}
