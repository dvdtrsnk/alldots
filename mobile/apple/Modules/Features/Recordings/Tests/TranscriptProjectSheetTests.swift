import CoreKit
import XCTest

@testable import RecordingsFeature

/// The rows of the choice of the project of a recording.
final class TranscriptProjectSheetTests: XCTestCase {

    // MARK: - Rows
    func testNoProjectComesFirstThenTheProjectsByTheirPathsWithThePresentOneMarked() {
        XCTAssertEqual(
            rows(search: "", currentId: "p2"),
            [
                TranscriptProjectOption(projectId: nil, path: nil, isShared: false, isSelected: false),
                TranscriptProjectOption(projectId: "p1", path: "Home", isShared: true, isSelected: false),
                TranscriptProjectOption(projectId: "p2", path: "Home > Kitchen", isShared: false, isSelected: true),
                TranscriptProjectOption(projectId: "p3", path: "Camp", isShared: false, isSelected: false)
            ]
        )
    }

    func testARecordingWithoutAProjectMarksNoProject() {
        XCTAssertEqual(rows(search: "", currentId: nil).map(\.isSelected), [true, false, false, false])
    }

    func testASearchKeepsNoProjectAndFindsAProjectAlsoByTheNameAboveIt() {
        let cases: [(search: String, ids: [String?])] = [
            ("kitchen", [nil, "p2"]),
            ("home", [nil, "p1", "p2"]),
            ("nothing", [nil]),
            ("  ", [nil, "p1", "p2", "p3"])
        ]
        for (search, ids) in cases {
            XCTAssertEqual(rows(search: search, currentId: nil).map(\.projectId), ids, search)
        }
    }

    // MARK: - Phases
    func testTheSheetShowsItsLoadingAndItsFailureInsteadOfRows() {
        let cases: [(TranscriptProjectsPhase, TranscriptProjectContent)] = [
            (.loading, .loading), (.error, .failure)
        ]
        for (phase, content) in cases {
            let picker = TranscriptProjectPicker(projects: projects, phase: phase)
            XCTAssertEqual(TranscriptProjectContent(picker, search: "", currentId: nil), content)
        }
    }

    // MARK: - Helpers
    private let projects = [
        ProjectRef(id: "p1", title: "Home", isShared: true),
        ProjectRef(id: "p2", title: "Kitchen", parentId: "p1", ancestors: ["Home"]),
        ProjectRef(id: "p3", title: "Camp")
    ]

    private func rows(search: String, currentId: String?) -> [TranscriptProjectOption] {
        TranscriptProjectOption.options(projects, search: search, currentId: currentId)
    }
}
