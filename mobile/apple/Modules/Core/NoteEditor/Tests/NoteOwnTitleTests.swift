import CoreKit
import XCTest

@testable import NoteEditor

@MainActor
final class NoteOwnTitleTests: XCTestCase {

    // MARK: - Properties
    private let garden = NoteEditorPathStep(itemId: "p1", title: "Garden", databaseKey: "projects")

    // MARK: - Tests
    func testASubpageIsCalledByTheLastStepOfItsPathAndAnotherPageByTheTitleOfItsNotes() {
        let cases: [(path: [NoteEditorPathStep], title: String)] = [
            ([], "Notes"),
            ([garden, NoteEditorPathStep(itemId: "n1", title: "Beds")], "Beds"),
            ([garden, NoteEditorPathStep(itemId: "n1", title: "")], "")
        ]
        for (path, title) in cases {
            XCTAssertEqual(NoteEditorState(phase: .content, title: "Notes", maxIndent: 5, path: path).ownTitle, title)
        }
    }

    func testASubpageOfASubpageOpensUnderTheTitleOfTheOneItIsOn() async throws {
        let model = ScriptedNoteEditorScreenModel(
            state: NoteEditorState(
                phase: .content,
                title: "Notes",
                maxIndent: 5,
                path: [garden, NoteEditorPathStep(itemId: "n1", title: "Beds")]
            ),
            effects: [.openPage(pageId: "n2", title: "Soil", focusTitle: false)]
        )
        let router = TrailSpy()
        let viewModel = NoteEditorViewModel(
            variant: .full,
            trail: ["Garden"],
            model: model,
            router: router,
            onTextChanged: { _ in }
        )
        let observing = Task { await viewModel.observe() }
        defer { observing.cancel() }
        for _ in 0..<200 where router.trails.isEmpty { try await Task.sleep(for: .milliseconds(10)) }

        XCTAssertEqual(router.trails, [["Garden", "Beds"]])
    }
}

@MainActor
private final class TrailSpy: NoteEditorRouting {

    private(set) var trails: [[String]] = []

    func showPage(pageId: String, title: String, trail: [String], focusTitle: Bool) {
        trails.append(trail)
    }
}
