import CoreKit
import XCTest

@testable import SempFeature

/// The symbol each problem category has on the status screen, and which of them belongs to Transcripts.
final class SempIssueSymbolTests: XCTestCase {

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
                XCTAssertEqual(issue(category).symbol(transcriptsEnabled: enabled), symbol, category)
            }
        }
    }

    func testATranscriptionProblemHasTheWaveformOnlyWhileTranscriptsAreOn() {
        XCTAssertEqual(issue("transcription").symbol(transcriptsEnabled: true), "waveform")
        XCTAssertEqual(issue("transcription").symbol(transcriptsEnabled: false), other)
    }

    func testACategoryTheAppDoesNotKnowHasTheGenericSymbol() {
        XCTAssertEqual(issue("unheard").symbol(transcriptsEnabled: true), other)
        XCTAssertEqual(issue("unheard").symbol(transcriptsEnabled: false), other)
    }

    // MARK: - Helpers
    private func issue(_ category: String) -> SempIssue {
        SempIssue(
            id: "p1", category: category, critical: false, title: "Title", text: "Text", since: nil,
            mergedCount: 1, projectName: nil, fix: nil, link: nil, busy: false, fixFailed: false
        )
    }
}
