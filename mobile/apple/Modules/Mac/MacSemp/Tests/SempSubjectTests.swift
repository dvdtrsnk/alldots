import AppKit
import CoreKit
import MacKit
@testable import MacSemp
import SwiftUI
import XCTest

/// What the pages of Semp offer as the object of a question in the panel beside them.
@MainActor
final class SempSubjectTests: XCTestCase {

    func testTheAgentOfAProjectOffersTheProject() async throws {
        let models = ScriptedScreenModelFactory()
        models.sempProjectAgent = { _ in
            ScriptedSempProjectAgentScreenModel(state: SempProjectAgentState(phase: .ready, projectName: "Web"))
        }
        let subject = try await subject(of: .projectAgent(projectId: "p1"), models)
        XCTAssertEqual(subject, SempTarget(kind: .project, title: "Web", itemId: "p1"))
    }

    func testARunOffersItself() async throws {
        let models = ScriptedScreenModelFactory()
        let run = SempRunView(
            id: "r1", title: "Overview", display: .done, trigger: .user, threadId: nil, projectName: nil,
            startedAt: "2026-12-21T13:24:02.000Z", durationMs: nil, approvalCount: 0, pendingApprovalCount: 0,
            errorSummary: nil, canRetry: false, totalCostUsd: 0, costIsEstimate: false, usage: []
        )
        models.sempRun = { _, _ in ScriptedSempRunScreenModel(state: SempRunState(phase: .ready, run: run)) }
        let subject = try await subject(of: .semp(.run(id: "r1", messageId: nil)), models)
        XCTAssertEqual(subject, SempTarget(kind: .run, title: "Overview", runId: "r1"))
    }

    // MARK: - Helpers
    /// Shows the page in a window until it says what it is about.
    private func subject(of destination: MacDestination, _ models: ScriptedScreenModelFactory) async throws
        -> SempTarget? {
        let context = MacPageContext(destination: destination, placement: .tab)
        let page = try XCTUnwrap(MacSempPages.view(for: destination, models: models))
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 600, height: 400), styleMask: .titled, backing: .buffered,
            defer: false
        )
        window.isReleasedWhenClosed = false
        window.contentView = NSHostingView(rootView: page.environment(\.macPageContext, context))
        window.orderFrontRegardless()
        for _ in 0..<200 where context.subject == nil { try await Task.sleep(for: .milliseconds(10)) }
        window.contentView = nil
        window.close()
        return context.subject
    }
}
