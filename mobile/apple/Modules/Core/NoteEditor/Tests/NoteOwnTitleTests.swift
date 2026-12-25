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

    func testATitleChangedElsewhereReplacesTheFieldUnlessAnotherOneIsBeingTyped() {
        let cases: [(field: String, isTyping: Bool, expected: String)] = [
            ("Beds", false, "Herbs"),
            ("Beds", true, "Herbs"),
            ("Raised beds", true, "Raised beds"),
            // Left in the field by a rename that was refused.
            ("Raised beds", false, "Herbs")
        ]
        for (field, isTyping, expected) in cases {
            let title = NoteEditorHeader.fieldTitle(field, shown: "Beds", next: "Herbs", isTyping: isTyping)
            XCTAssertEqual(title, expected, "\(field), typing: \(isTyping)")
        }
    }

    func testATitleTypedWhileThePageIsRenamedNamesTheOneItWasTypedOver() {
        var typing = NoteTitleTyping()
        typing.begin(title: "Beds")
        typing.pageRenamed(to: "Herbs", taken: false)
        XCTAssertEqual(typing.send("Raised beds", title: "Herbs"), "Beds")
    }

    func testATitleTypedOverTheOneThePageHasNamesNone() {
        var typing = NoteTitleTyping()
        typing.begin(title: "Beds")
        XCTAssertNil(typing.send("Raised beds", title: "Beds"))

        typing = NoteTitleTyping()
        typing.begin(title: "Beds")
        typing.pageRenamed(to: "Herbs", taken: true)
        XCTAssertNil(typing.send("Raised beds", title: "Herbs"), "the field took the new title")
    }

    func testATitleTypedWhileTheOneBeforeItIsOnItsWayIsTypedOverThatOne() {
        var typing = NoteTitleTyping()
        typing.begin(title: "Beds")
        _ = typing.send("Herbs", title: "Beds")
        typing.begin(title: "Beds")
        typing.pageRenamed(to: "Herbs", taken: false)
        XCTAssertNil(typing.send("Herbs and more", title: "Herbs"))
    }

    func testATitleTypedAfterARenameFailedIsTypedOverTheOneThePageHas() {
        var typing = NoteTitleTyping()
        typing.begin(title: "Beds")
        _ = typing.send("Herbs", title: "Beds")
        typing.renameFailed(title: "Beds")
        typing.begin(title: "Beds")
        XCTAssertNil(typing.send("Raised beds", title: "Beds"))

        typing = NoteTitleTyping()
        typing.begin(title: "Beds")
        _ = typing.send("Herbs", title: "Beds")
        typing.begin(title: "Beds")
        typing.renameFailed(title: "Beds")
        XCTAssertNil(typing.send("Raised beds", title: "Beds"), "the typing began before the rename failed")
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
            onTextChanged: { _, _ in }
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
