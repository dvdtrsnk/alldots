import XCTest

@testable import CoreKit

/// Which toggles are drawn closed, before, while and after a page shows a review.
@MainActor
final class NoteFoldsTests: XCTestCase {

    private let outline = NoteOutline([
        NoteEditorBlock(id: "outer", type: .toggle),
        NoteEditorBlock(id: "inner", type: .toggle, indent: 1),
        NoteEditorBlock(id: "deep", type: .text, indent: 2),
        NoteEditorBlock(id: "other", type: .toggle),
        NoteEditorBlock(id: "child", type: .text, indent: 1),
        NoteEditorBlock(id: "after", type: .text)
    ])

    private let all: Set<String> = ["outer", "inner", "other"]

    func testATogglesThatHidesAMarkedBlockOrARemovedOneIsDrawnOpen() {
        let gone = NoteEditorBlock(id: "gone", type: .text)
        let cases: [(String, NoteEditorReview?, Set<String>)] = [
            ("no review", nil, all),
            ("added deep inside", NoteEditorReview(added: ["deep"]), ["other"]),
            ("changed deep inside", NoteEditorReview(changed: ["deep"]), ["other"]),
            (
                "removed before a hidden block",
                NoteEditorReview(removed: [NoteEditorGhost(beforeBlockId: "child", block: gone)]),
                ["outer", "inner"]
            ),
            ("removed at the end", NoteEditorReview(removed: [NoteEditorGhost(beforeBlockId: nil, block: gone)]), all),
            ("a marked block in front", NoteEditorReview(changed: ["outer"]), all)
        ]
        for (name, review, closed) in cases {
            XCTAssertEqual(folds().closed(review: review, outline: outline), closed, name)
        }
    }

    func testWhatThePersonOpensOrClosesUnderAReviewStaysSo() {
        let review = NoteEditorReview(added: ["deep", "child"])
        // What the person does, what is drawn under the review then, and what once it ends.
        struct Case {
            let name: String
            let act: (inout NoteFolds) -> Void
            let during: Set<String>
            let after: Set<String>
        }
        let cases = [
            Case(name: "nothing", act: { _ in }, during: [], after: all),
            Case(
                name: "closes one the review opened",
                act: { $0.set(["outer"], closed: true, reviewing: true) }, during: ["outer"], after: all
            ),
            Case(
                name: "opens one",
                act: { $0.set(["other"], closed: false, reviewing: true) }, during: [], after: ["outer", "inner"]
            ),
            Case(
                name: "edits a block the review shows",
                act: { $0.reveal("deep", outline: self.outline, closed: []) }, during: [], after: all
            )
        ]
        for expected in cases {
            var folds = folds()
            expected.act(&folds)

            XCTAssertEqual(folds.closed(review: review, outline: outline), expected.during, expected.name)
            folds.endReview()
            XCTAssertEqual(folds.closed(review: nil, outline: outline), expected.after, expected.name)
        }
    }

    func testTheNextReviewOpensAToggleThePersonClosedUnderTheLastOne() {
        let review = NoteEditorReview(added: ["child"])
        var folds = folds()
        folds.set(["other"], closed: true, reviewing: true)

        folds.endReview()

        XCTAssertEqual(folds.closed(review: review, outline: outline), ["outer", "inner"])
    }

    func testAToggleAReviewOpenedStaysOpenWhenItsMarksMove() {
        let gone = NoteEditorBlock(id: "gone", type: .text)
        let before = { (id: String) in NoteEditorReview(removed: [NoteEditorGhost(beforeBlockId: id, block: gone)]) }
        var folds = folds()
        folds.hold(review: before("child"), outline: outline)

        folds.hold(review: before("after"), outline: outline)

        XCTAssertEqual(folds.closed(review: before("after"), outline: outline), ["outer", "inner"])
        folds.endReview()
        XCTAssertEqual(folds.closed(review: nil, outline: outline), all)
    }

    private func folds() -> NoteFolds {
        var folds = NoteFolds()
        folds.set(all, closed: true, reviewing: false)
        return folds
    }
}
