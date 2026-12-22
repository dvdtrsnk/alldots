import CoreKit
@testable import MacSemp
import XCTest

@MainActor
final class SempInstructionsWorkTests: XCTestCase {

    func testQuittingSavesTheLastWordsAndEndsWithoutAsking() async {
        let model = ScriptedSempProjectAgentScreenModel(state: SempProjectAgentState(phase: .ready))
        let page = SempInstructionsWork.Page(model)
        let work = SempInstructionsWork()
        work.confirmsLoss = { XCTFail("Everything was saved"); return false }
        work.open(page)
        XCTAssertFalse(work.hasWork)
        page.drafts[.purpose] = "Help"
        XCTAssertTrue(work.hasWork)

        let mayQuit = await work.finish()

        XCTAssertTrue(mayQuit)
        XCTAssertEqual(model.actions, [.saveSection(.purpose, text: "Help")])
        XCTAssertFalse(work.hasWork)
    }

    func testWordsThatWereNotSavedAskBeforeTheAppQuits() async {
        let model = ScriptedSempProjectAgentScreenModel(
            state: SempProjectAgentState(phase: .ready, saveState: .failed)
        )
        let page = SempInstructionsWork.Page(model)
        let work = SempInstructionsWork()
        work.open(page)
        page.drafts[.general] = "Be short"
        work.confirmsLoss = { false }
        let stays = await work.finish()
        XCTAssertFalse(stays)
        page.drafts[.general] = "Be short"
        work.confirmsLoss = { true }
        let quits = await work.finish()
        XCTAssertTrue(quits)
    }
}
