import CoreKit
import XCTest

@testable import MailFeature

final class ProjectMailTests: XCTestCase {

    // MARK: - Texts
    func testEachTextOfAProjectsMailIsInBothLanguagesAndNamesNoSpace() throws {
        let keys = [
            "projectMail.empty", "projectMail.empty.message", "projectMail.addedBy %@", "projectMail.openOwn",
            "projectMail.takeOut", "projectMail.takeOut.title %@", "projectMail.takeOut.message",
            "projectMail.takeOut.message.others", "projectMail.missing.pending", "projectMail.missing.mailbox",
            "projectMail.missing.notFound", "projectMail.missing.unreachable", "projectMail.missing.tooLarge",
            "compose.seenIn %@", "compose.seenIn.several %@"
        ]
        for language in ["en", "cs"] {
            let bundle = try bundle(language)
            for key in keys {
                let value = bundle.localizedString(forKey: key, value: "MISSING", table: nil)
                XCTAssertNotEqual(value, "MISSING", "\(language) \(key)")
                XCTAssertFalse(value.lowercased().contains("space"), "\(language) \(key)")
                XCTAssertFalse(value.lowercased().contains("prostor"), "\(language) \(key)")
            }
            for reason in ProjectMailMissing.allCases {
                XCTAssertFalse(ProjectMailText.missing(reason, bundle: bundle).hasPrefix("projectMail."))
            }
        }
    }

    func testTheQuestionSaysWhatOthersAddedOnlyWhenTheyDid() throws {
        let english = try bundle("en")
        for others in [true, false] {
            let question = ProjectMailTakeOut(projectId: "p1", projectName: "Chata", others: others)

            XCTAssertTrue(ProjectMailText.takeOutTitle(question, bundle: english).contains("Chata"))
            XCTAssertEqual(
                ProjectMailText.takeOutMessage(question, bundle: english).contains("Somebody else added it"),
                others
            )
        }
    }

    func testTheLineOfAnAnswerNamesEveryProjectAndIsNotThereWithoutOne() throws {
        let english = try bundle("en")

        XCTAssertNil(ProjectMailText.seenIn([], bundle: english))
        XCTAssertEqual(
            ProjectMailText.seenIn(["Chata"], bundle: english), "Everybody in Chata will read this message too."
        )
        let both = try XCTUnwrap(ProjectMailText.seenIn(["Chata", "Dům"], bundle: english))
        XCTAssertTrue(both.contains("Chata") && both.contains("Dům"))
    }

    // MARK: - Roles
    @MainActor
    func testTheMenuOffersWhatThePersonMayDo() {
        let cases: [(name: String, canRemove: Bool, hasOwn: Bool, expected: [ProjectMailMenuItem])] = [
            ("the owner who has it too", true, true, [.openOwn, .takeOut]),
            ("an editor who added it", true, true, [.openOwn, .takeOut]),
            ("an editor who has no copy", true, false, [.takeOut]),
            ("a viewer who has it", false, true, [.openOwn]),
            ("a viewer", false, false, [])
        ]
        for row in cases {
            let state = ProjectMailThreadState(phase: .content, canRemove: row.canRemove, hasOwn: row.hasOwn)

            XCTAssertEqual(ProjectMailThreadScreen.menuEntries(state), row.expected, row.name)
            XCTAssertEqual(
                ProjectMailThreadScreen.barItems(state) { _ in }.isEmpty, row.expected.isEmpty, row.name
            )
        }
    }

    @MainActor
    func testTakingOutSendsOnlyTheQuestion() {
        XCTAssertEqual(ProjectMailMenuItem.takeOut.action, .takeOut(projectId: nil))
        XCTAssertEqual(ProjectMailMenuItem.openOwn.action, .openOwn)
    }

    // MARK: - Choice of the project
    @MainActor
    func testTheDialogClosingAfterAChosenProjectSendsNoDismissal() {
        let choices = [ProjectMailProject(id: "p1", name: "Chata"), ProjectMailProject(id: "p2", name: "Byt")]
        let cases: [(name: String, chosen: String?, expected: [ProjectMailThreadAction])] = [
            ("a tap outside the choice", nil, [.takeOut(projectId: nil), .dismissTakeOut]),
            ("a chosen project", "p2", [.takeOut(projectId: nil), .takeOut(projectId: "p2")])
        ]
        for row in cases {
            let model = ScriptedProjectMailThreadScreenModel(
                state: ProjectMailThreadState(phase: .content, takeOutFrom: choices)
            )
            let viewModel = ProjectMailThreadViewModel(model: model, router: MailRouterSpy())

            viewModel.send(.takeOut(projectId: nil))
            if let chosen = row.chosen { viewModel.send(.takeOut(projectId: chosen)) }
            viewModel.dismissProjectChoice()

            XCTAssertEqual(model.actions, row.expected, row.name)
        }
    }

    // MARK: - Effects
    @MainActor
    func testARowOfTheListOpensItsConversationInItsSpace() async throws {
        let router = MailRouterSpy()
        let model = ScriptedProjectMailScreenModel(state: ProjectMailState(phase: .content))
        let viewModel = ProjectMailViewModel(model: model, router: router)
        let observer = Task { await viewModel.observe() }
        defer { observer.cancel() }

        model.emit(.openThread(threadId: "t1", spaceId: "s1"))

        try await eventually { router.calls == ["project thread s1 t1"] }
    }

    @MainActor
    func testTheEffectsOfAConversationReachTheRouterAndThePreviewGoesWithTheScreen() async throws {
        let router = MailRouterSpy()
        let model = ScriptedProjectMailThreadScreenModel(state: ProjectMailThreadState(phase: .content))
        let viewModel = ProjectMailThreadViewModel(model: model, router: router)
        let observer = Task { await viewModel.observe() }
        defer { observer.cancel() }

        model.emit(.openFile(fileItemId: "f1", spaceId: "s1"))
        model.emit(.openTask(taskId: "k1", spaceId: "s1"))
        model.emit(.openOwnThread(threadId: "t2"))
        model.emit(.compose(.new))
        viewModel.openProject("p1", spaceId: "s1")
        model.emit(.preview(filename: "a/b.txt", contentType: "text/plain", data: Data("x".utf8)))
        try await eventually { viewModel.previewURL != nil }
        let url = try XCTUnwrap(viewModel.previewURL)
        XCTAssertEqual(url.lastPathComponent, "a-b.txt")
        model.emit(.close)
        try await eventually { viewModel.closeRequests == 1 }

        XCTAssertNil(viewModel.previewURL)
        XCTAssertFalse(FileManager.default.fileExists(atPath: url.path))
        XCTAssertEqual(router.calls.sorted(), [
            "compose new", "space s1 file f1", "space s1 project p1", "space s1 task k1", "thread t2"
        ])
    }
}

// MARK: - Helpers
private extension ProjectMailTests {

    @MainActor
    func eventually(_ condition: @MainActor () -> Bool) async throws {
        for _ in 0..<200 {
            if condition() { return }
            try await Task.sleep(for: .milliseconds(10))
        }
        XCTFail("The condition did not hold in time")
    }

    /// The texts of the module in `language`.
    func bundle(_ language: String) throws -> Bundle {
        let path = try XCTUnwrap(Bundle.module.path(forResource: language, ofType: "lproj"), language)
        return try XCTUnwrap(Bundle(path: path), language)
    }
}
