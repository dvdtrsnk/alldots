import CoreKit
import SwiftUI
import XCTest

@testable import RecordingsFeature

/// What the recordings and the transcript offer in a shared space: a member who can only read has no recorder and no
/// editing control, and a space's transcript opens no event page.
final class SpaceControlsShowingTests: XCTestCase {

    // MARK: - Recorder
    func testTheRecordingsOfAMemberWhoCanOnlyReadHaveNoRecorderUnlessItHoldsATakeOnlyItCanEnd() {
        for recorder in RecorderInHand.every {
            XCTAssertTrue(RecordingsState(readOnly: false).showsRecorder(recorder.state), "can write, \(recorder.name)")
            XCTAssertEqual(
                RecordingsState(readOnly: true).showsRecorder(recorder.state),
                recorder.holdsATake,
                "read only, \(recorder.name)"
            )
        }
    }

    // MARK: - Changes
    func testATranscriptOffersChangesUnlessTheMemberCanOnlyRead() {
        struct Case {
            let inSpace: Bool
            let readOnly: Bool
            let offers: Bool
            let opensEvent: Bool
            let explainsSemp: Bool
        }
        let cases = [
            Case(inSpace: false, readOnly: false, offers: true, opensEvent: true, explainsSemp: true),
            Case(inSpace: true, readOnly: false, offers: true, opensEvent: false, explainsSemp: false),
            Case(inSpace: true, readOnly: true, offers: false, opensEvent: false, explainsSemp: false)
        ]
        for row in cases {
            let state = TranscriptState(inSpace: row.inSpace, readOnly: row.readOnly)
            XCTAssertEqual(state.offersChanges, row.offers, "\(row)")
            XCTAssertEqual(state.opensEventPage, row.opensEvent, "\(row)")
            XCTAssertEqual(state.explainsSemp, row.explainsSemp, "\(row)")
        }
    }

    @MainActor
    func testTheActionItemsOfAViewersTranscriptHaveNoButtonAndAnEditorsHaveOne() {
        let row = TranscriptActionRow(
            id: 1, text: "Send the offer", ownerLabel: nil, due: nil, state: .open, isMine: false, busy: false
        )
        XCTAssertNil(rendering(of: row, readOnly: true), "A viewer takes up no action item")
        XCTAssertNotNil(rendering(of: row, readOnly: false), "An editor does")
    }

    // MARK: - Private
    @MainActor
    private func rendering(of row: TranscriptActionRow, readOnly: Bool) -> CGImage? {
        let model = ScriptedTranscriptScreenModel(state: TranscriptState(inSpace: true, readOnly: readOnly))
        let screen = TranscriptScreen(viewModel: TranscriptViewModel(model: model, router: RouterSpy()))
        let renderer = ImageRenderer(content: screen.actionButton(row).padding())
        renderer.scale = 1
        _ = renderer.cgImage
        return renderer.cgImage
    }
}
