import CoreKit
import XCTest

@testable import SempFeature

/// The symbol each problem category has on the status screen, and which of them belongs to Transcripts.
final class SempStatusSymbolTests: XCTestCase {

    // MARK: - Properties
    private let other = "exclamationmark.circle"

    // MARK: - Tests
    func testAnIssueOfEveryOtherCategoryHasItsOwnSymbolWhateverTheSwitch() {
        let symbols = [
            "mail": "envelope",
            "agents": "bubble.left",
            "guidance": "doc.text",
            "automation": "gearshape.2",
            "backup": "externaldrive"
        ]
        for (category, symbol) in symbols {
            for enabled in [true, false] {
                XCTAssertEqual(status(transcriptsEnabled: enabled).symbol(of: issue(category)), symbol, category)
            }
        }
    }

    func testATranscriptionProblemHasTheWaveformOnlyWhileTranscriptsAreOn() {
        XCTAssertEqual(status(transcriptsEnabled: true).symbol(of: issue("transcription")), "waveform")
        XCTAssertEqual(status(transcriptsEnabled: false).symbol(of: issue("transcription")), other)
    }

    func testACategoryTheAppDoesNotKnowHasTheGenericSymbol() {
        XCTAssertEqual(status(transcriptsEnabled: true).symbol(of: issue("unheard")), other)
        XCTAssertEqual(status(transcriptsEnabled: false).symbol(of: issue("unheard")), other)
    }

    // MARK: - Helpers
    private func status(transcriptsEnabled: Bool) -> SempStatusState {
        SempStatusState(phase: .ready, transcriptsEnabled: transcriptsEnabled)
    }

    private func issue(_ category: String) -> SempIssue {
        SempIssue(
            id: "p1", category: category, critical: false, title: "Title", text: "Text", since: nil,
            mergedCount: 1, projectName: nil, fix: nil, link: nil, busy: false, fixFailed: false
        )
    }
}
