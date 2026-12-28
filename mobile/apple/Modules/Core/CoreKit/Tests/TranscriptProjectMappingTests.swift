import SharedSDK
import XCTest

@testable import CoreKit

/// Checks the mapping of the project of a transcript, its picker, its move and the actions about them.
final class TranscriptProjectMappingTests: XCTestCase {

    @MainActor
    func testTheStateMapsThePickerTheMoveAndWhetherTheProjectCanBeSet() {
        let phases: [(SharedSDK.TranscriptProjectsPhase, CoreKit.TranscriptProjectsPhase)] = [
            (.loading, .loading), (.ready, .ready), (.error, .error)
        ]
        for (shared, expected) in phases {
            let picker = SharedSDK.TranscriptProjectPicker(
                projects: [
                    SharedSDK.ProjectRef(
                        id: "p1", title: "Chata", color: nil, parentId: nil, ancestors: [], spaceId: "s1",
                        isShared: true, readOnly: false, eventColor: nil
                    )
                ],
                phase: shared
            )
            let mapped = SharedTranscriptScreenModel.state(state(picker: picker, canSetProject: true))
            XCTAssertEqual(mapped.picker?.phase, expected)
            XCTAssertEqual(mapped.picker?.projects.map(\.id), ["p1"])
            XCTAssertTrue(mapped.canSetProject)
            XCTAssertTrue(mapped.project?.isShared ?? false)
        }
        let closed = SharedTranscriptScreenModel.state(state(picker: nil, canSetProject: false))
        XCTAssertNil(closed.picker)
        XCTAssertFalse(closed.canSetProject)
        XCTAssertEqual(closed.move, CoreKit.ItemMoveView())
        let asking = SharedSDK.ItemMoveView(
            offer: nil, working: false, preparing: true, refusal: nil, failure: nil, events: []
        )
        let moving = SharedTranscriptScreenModel.state(state(picker: nil, canSetProject: true, move: asking))
        XCTAssertEqual(moving.move, CoreKit.ItemMoveView(preparing: true))
    }

    @MainActor
    func testEveryProjectActionMapsToItsKotlinAction() {
        func action(_ action: CoreKit.TranscriptProjectAction) -> any SharedSDK.TranscriptAction {
            SharedTranscriptScreenModel.action(.project(action))
        }
        XCTAssertTrue(action(.openPicker) is SharedSDK.TranscriptActionProjectOpenPicker)
        XCTAssertTrue(action(.retry) is SharedSDK.TranscriptActionProjectRetry)
        XCTAssertTrue(action(.closePicker) is SharedSDK.TranscriptActionProjectClosePicker)
        XCTAssertTrue(action(.confirmMove) is SharedSDK.TranscriptActionProjectConfirmMove)
        XCTAssertTrue(action(.dismissMove) is SharedSDK.TranscriptActionProjectDismissMove)
        for projectId in ["p1", nil] {
            let pick = action(.pick(projectId: projectId)) as? SharedSDK.TranscriptActionProjectPick
            XCTAssertNotNil(pick)
            XCTAssertEqual(pick?.projectId, projectId)
        }
    }

    private func state(
        picker: SharedSDK.TranscriptProjectPicker?,
        canSetProject: Bool,
        move: SharedSDK.ItemMoveView? = nil
    ) -> SharedSDK.TranscriptState {
        SharedSDK.TranscriptState(
            phase: .content, failure: nil, refreshing: false, title: "", date: nil, durationSeconds: nil,
            language: nil, status: nil, eventId: nil, eventName: nil,
            project: SharedSDK.TranscriptContextItem(id: "p1", name: "Chata", inherited: false, isShared: true),
            company: nil, people: [], summary: nil, decisions: [], actionItems: [], tab: .summary, query: "",
            segments: [], matchCount: 0, speakerMenu: nil, candidates: [], ownCandidates: [], bring: nil, candidatesLoading: false,
            player: SharedSDK.TranscriptPlayer(
                available: false, failed: false, playing: false, position: 0, duration: 0, rate: 1
            ),
            working: false, writeFailure: nil, readable: false, inSpace: false, readOnly: false, picker: picker,
            move: move ?? SharedSDK.ItemMoveView(
                offer: nil, working: false, preparing: false, refusal: nil, failure: nil, events: []
            ),
            canSetProject: canSetProject
        )
    }
}
