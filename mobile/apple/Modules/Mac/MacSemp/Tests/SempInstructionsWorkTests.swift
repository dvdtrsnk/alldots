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
        let page = SempInstructionsWork.Page(projectId: "p1", model)
        page.write("Help", in: .purpose)
        page.flush()
        model.publish(state(.failed))
        return page
    }

    private func state(_ saveState: SempSaveState, purpose: String = "") -> SempProjectAgentState {
        SempProjectAgentState(
            phase: .ready,
            sections: SempSections(purpose: purpose, allowed: "", notAllowed: "", general: ""),
            saveState: saveState
        )
    }

    private func waitUntil(_ condition: () -> Bool) async {
        for _ in 0..<200 where !condition() { try? await Task.sleep(for: .milliseconds(10)) }
    }

    // MARK: - Quitting
    func testQuittingSavesTheLastWordsAndEndsWithoutAsking() async {
        let model = model()
        let page = SempInstructionsWork.Page(projectId: "p1", model)
        let work = SempInstructionsWork(openWork: openWork) { _ in
            XCTFail("Everything was saved")
            return false
        }
        work.open(page)
        XCTAssertFalse(openWork.hasWork)
        page.write("Help", in: .purpose)
        XCTAssertTrue(openWork.hasWork)
        model.publish(state(.saving))
        Task {
            try? await Task.sleep(for: .milliseconds(100))
            model.publish(state(.saved))
        }

        let mayQuit = await openWork.finish()

        XCTAssertTrue(mayQuit)
        XCTAssertEqual(model.actions, [.saveSection(.purpose, text: "Help")])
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
            XCTAssertEqual(model.actions, [.saveSection(.purpose, text: "Help"), .retrySave])
        }
    }

    func testWordsStillInAFieldOverNewerInstructionsAreWork() async {
        let model = model()
        let page = SempInstructionsWork.Page(projectId: "p1", model)
        let work = SempInstructionsWork(openWork: openWork) { _ in false }
        work.open(page)
        page.write("Mine", in: .purpose)
        page.flush()
        model.publish(state(.conflict, purpose: "Theirs"))
        XCTAssertTrue(openWork.hasWork)

        let mayQuit = await openWork.finish()
        XCTAssertFalse(mayQuit)
        XCTAssertEqual(model.actions.suffix(2), [.saveSection(.purpose, text: "Mine"), .retrySave])

        page.write("Theirs", in: .purpose)
        page.flush()
        XCTAssertFalse(openWork.hasWork, "The field took the newer text, so nothing of the person's is left in it")
    }

    func testAnOlderSavedTextIsNotPutOverNewerInstructions() async {
        let model = model()
        let page = SempInstructionsWork.Page(projectId: "p1", model)
        page.write("Old", in: .purpose)
        page.flush()
        model.publish(state(.saved, purpose: "Old"))
        page.write("Rule", in: .general)
        page.flush()
        model.publish(state(.conflict, purpose: "Theirs"))
        XCTAssertNil(page.written(in: .purpose))
        page.flushAll()
        XCTAssertEqual(model.actions.dropFirst(2), [.saveSection(.general, text: "Rule"), .retrySave])
    }

    func testAFailedAnswerAboutAFindingIsNoWork() {
        let model = model()
        let page = SempInstructionsWork.Page(projectId: "p1", model)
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

    func testAClosedPageDoesNotWriteOverNewerInstructions() async {
        let model = model()
        let work = SempInstructionsWork(openWork: openWork) { _ in false }
        let page = failedPage(model)
        work.open(page)
        work.close(page)
        model.publish(state(.conflict, purpose: "Theirs"))
        let sent = model.actions

        let mayQuit = await openWork.finish()

        XCTAssertFalse(mayQuit)
        XCTAssertEqual(model.actions, sent + [.retrySave])
    }

    func testOpeningTheProjectAgainShowsTheUnsavedWords() {
        let work = SempInstructionsWork(openWork: openWork) { _ in false }
        let page = failedPage(model())
        work.open(page)
        XCTAssertFalse(work.page(projectId: "p1", make: model) === page, "Two tabs do not share a page")
        work.close(page)

        XCTAssertFalse(work.page(projectId: "p2", make: model) === page)
        let again = work.page(projectId: "p1", make: model)
        XCTAssertTrue(again === page)
        XCTAssertEqual(again.written(in: .purpose), "Help")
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
