import CoreKit
import MacKit
@testable import MacSemp
import SwiftUI
import XCTest

/// The proposed instructions of a shared project, and what a person who can only read is offered.
@MainActor
final class SempProposalTests: XCTestCase {

    private let models = ScriptedScreenModelFactory()

    func testAcceptAndDiscardSendOneActionEach() async throws {
        for (identifier, action) in [
            (MacSempIdentifiers.proposalAccept, SempProjectAgentAction.acceptProposal),
            (MacSempIdentifiers.proposalDiscard, .discardProposal)
        ] {
            let (model, page) = try await agent(state())
            defer { page.close() }
            page.press(identifier)
            await page.until { !model.actions.isEmpty }
            XCTAssertEqual(model.actions, [action], identifier)
        }
    }

    func testTheProposalIsBlockedWhileSomethingIsWrittenOrSavedOrAnswered() async throws {
        var saving = state()
        saving.saveState = .saving
        var answering = state()
        answering.answeringProposal = true
        for blocked in [saving, answering] {
            let (model, page) = try await agent(blocked)
            page.press(MacSempIdentifiers.proposalAccept)
            try await Task.sleep(for: .milliseconds(100))
            XCTAssertEqual(model.actions, [])
            page.close()
        }
    }

    func testTheProposalIsBlockedWhileTypedWordsAreNotSaved() async throws {
        let (model, page) = try await agent(state())
        defer { page.close() }
        let field = try XCTUnwrap(page.views(NSTextView.self).first { $0.isEditable })
        field.insertText("Mine", replacementRange: NSRange(location: 0, length: 0))
        try await Task.sleep(for: .milliseconds(100))
        page.press(MacSempIdentifiers.proposalAccept)
        try await Task.sleep(for: .milliseconds(100))
        XCTAssertFalse(model.actions.contains(.acceptProposal), "\(model.actions)")
    }

    func testAFailureLeavesTheProposalOnThePage() async throws {
        var failed = state()
        failed.changeFailed = true
        let (_, page) = try await agent(failed)
        defer { page.close() }
        XCTAssertTrue(page.identifiers().contains(MacSempIdentifiers.proposal))
        XCTAssertTrue(page.identifiers().contains(MacSempIdentifiers.agentChangeFailed))
    }

    func testWithoutANameTheSentenceIsAnotherOne() {
        let bundle = Bundle(for: SempInstructionsWork.self)
        for key in ["semp.agent.proposal.by", "semp.agent.proposal.byUnknown"] {
            XCTAssertNotEqual(bundle.localizedString(forKey: key, value: nil, table: nil), key)
        }
        XCTAssertNotEqual(
            bundle.localizedString(forKey: "semp.agent.proposal.by", value: nil, table: nil),
            bundle.localizedString(forKey: "semp.agent.proposal.byUnknown", value: nil, table: nil)
        )
    }

    func testAPersonWhoCanOnlyReadChangesNothingAndCanCopyTheRefusedTextAndAnEditorChangesAll() async throws {
        for canEdit in [false, true] {
            var shown = state()
            shown.canEdit = canEdit
            shown.proposed = nil
            shown.saveState = .failed
            shown.sections = SempSections(purpose: "My refused words", allowed: "", notAllowed: "", general: "")
            let (model, page) = try await agent(shown)
            defer { page.close() }
            XCTAssertEqual(page.views(NSTextView.self).contains { $0.isEditable }, canEdit)
            page.press(MacSempIdentifiers.toolPrefix + "g1")
            page.press(MacSempIdentifiers.taskPrefix + "h1")
            try await Task.sleep(for: .milliseconds(100))
            XCTAssertEqual(model.actions.isEmpty, !canEdit, "\(model.actions)")
            XCTAssertTrue(page.labels().contains { $0.contains("My refused words") })
            let unsaved = Bundle(for: SempInstructionsWork.self)
                .localizedString(forKey: "semp.agent.instructions.unsaved", value: nil, table: nil)
            XCTAssertEqual(page.labels().contains { $0.contains(unsaved) }, !canEdit)
            XCTAssertEqual(page.identifiers().contains(MacSempIdentifiers.agentSave), canEdit)
        }
    }

    // MARK: - Helpers
    private func state() -> SempProjectAgentState {
        SempProjectAgentState(
            phase: .ready, projectName: "Web",
            sections: SempSections(purpose: "", allowed: "", notAllowed: "", general: ""),
            servers: [SempToolServer(id: "s1", name: "Alldots", online: true, tools: [
                SempToolRow(registrationId: "g1", label: "Create a task", requiresApproval: false, granted: false)
            ])],
            tasks: [SempTaskRow(
                id: "h1", name: "Morning", ruleLabel: "Daily", enabled: false, threadId: nil, lastAt: nil,
                lastFailed: false, lastWaiting: false, lastErrorSummary: nil, task: "Send.", rule: nil, canRun: false
            )],
            proposed: SempProposedText(text: "Be kind.", savedByName: nil)
        )
    }

    private func agent(_ state: SempProjectAgentState) async throws -> (
        ScriptedSempProjectAgentScreenModel, ShownPage
    ) {
        let model = ScriptedSempProjectAgentScreenModel(state: state)
        models.space = { spaceId in
            let space = ScriptedSpaceScreenModelFactory(spaceId)
            space.sempProjectAgent = { _ in model }
            return space
        }
        let page = try ShownPage(
            MacSempPages.view(for: .projectAgent(projectId: "p", spaceId: "s"), models: models)
        )
        await page.until { model.observations > 0 }
        await page.until { page.identifiers().contains(MacSempIdentifiers.projectAgent) }
        return (model, page)
    }
}
