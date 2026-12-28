import AppKit
import CoreKit
import MacKit
@testable import MacSemp
import SwiftUI
import XCTest

/// When a conversation goes along with what is added to it, and when it leaves the reader in peace.
@MainActor
final class SempTimelineTests: XCTestCase {

    // MARK: - Decision
    func testTheEndIsMeasuredFromTheBarThatLiesOverTheConversation() {
        for bar: CGFloat in [0, 76] {
            for (distance, isAtEnd) in [(0, true), (119, true), (120, false), (500, false)] {
                XCTAssertEqual(
                    SempTimelinePlace.isAtEnd(
                        contentHeight: 2_000, visibleMaxY: 2_000 + bar - CGFloat(distance), bottomBar: bar
                    ),
                    isAtEnd, "\(distance) above the end with a bar of \(bar)"
                )
            }
            XCTAssertTrue(
                SempTimelinePlace.isAtEnd(contentHeight: 100, visibleMaxY: 600, bottomBar: bar),
                "A conversation shorter than the page"
            )
        }
    }

    func testOnlySomebodyAtTheEndIsTakenAlong() {
        let old = SempTimelinePlace(isAtEnd: false, contentHeight: 2_000, viewportHeight: 400)
        let longer = SempTimelinePlace(isAtEnd: false, contentHeight: 2_300, viewportHeight: 400)
        let covered = SempTimelinePlace(isAtEnd: false, contentHeight: 2_000, viewportHeight: 250)
        let scrolled = SempTimelinePlace(isAtEnd: false, contentHeight: 2_000, viewportHeight: 400)
        XCTAssertTrue(longer.followsEnd(since: old, wasAtEnd: true, isAnswering: true))
        XCTAssertFalse(
            longer.followsEnd(since: old, wasAtEnd: true, isAnswering: false), "The steps of an old answer unfold"
        )
        XCTAssertTrue(covered.followsEnd(since: old, wasAtEnd: true, isAnswering: false))
        XCTAssertFalse(scrolled.followsEnd(since: old, wasAtEnd: true, isAnswering: true), "The reader scrolls away")
        for new in [longer, covered, scrolled] {
            XCTAssertFalse(new.followsEnd(since: old, wasAtEnd: false, isAnswering: true))
        }
    }

    // MARK: - In a page
    func testAnAnswerInTheMakingStaysInSightForSomebodyAtTheEnd() async throws {
        let shown = try await ShownTimeline(placement: .tab)
        defer { shown.close() }
        XCTAssertEqual(shown.distanceToEnd, 0, accuracy: 2)
        for lines in [1, 8, 20] {
            let height = shown.contentHeight
            shown.answer(lines: lines)
            await shown.until { shown.contentHeight > height && shown.distanceToEnd < 2 }
            XCTAssertGreaterThan(shown.contentHeight, height)
            XCTAssertEqual(shown.distanceToEnd, 0, accuracy: 2, "\(lines) steps")
        }
    }

    func testAnAnswerDoesNotPullBackSomebodyWhoReadsFurtherUp() async throws {
        let shown = try await ShownTimeline(placement: .tab)
        defer { shown.close() }
        try await shown.scroll(by: -400)
        let offset = shown.offset
        for lines in [1, 8, 20] {
            let height = shown.contentHeight
            shown.answer(lines: lines)
            await shown.until { shown.contentHeight > height }
            await shown.settle()
            XCTAssertEqual(shown.offset, offset, accuracy: 1, "\(lines) steps")
        }
    }

    func testAComposerOfFiveLinesPushesTheLastMessageUp() async throws {
        for placement in [MacPagePlacement.tab, .panel] {
            let shown = try await ShownTimeline(placement: placement)
            defer { shown.close() }
            let bar = shown.bottomBar
            shown.composer?.insertText("1\n2\n3\n4\n5", replacementRange: NSRange(location: 0, length: 0))
            await shown.until { shown.bottomBar > bar + 40 && shown.distanceToEnd < 2 }
            XCTAssertGreaterThan(shown.bottomBar, bar + 40)
            XCTAssertEqual(shown.distanceToEnd, 0, accuracy: 2)

            try await shown.scroll(by: -400)
            let offset = shown.offset
            shown.composer?.insertText("\n6\n7", replacementRange: NSRange(location: 9, length: 0))
            await shown.settle()
            XCTAssertEqual(shown.offset, offset, accuracy: 1)
        }
    }
}

// MARK: - Fixture
/// A long conversation in a window, read through the scroll view it is in.
@MainActor
private final class ShownTimeline {

    // MARK: - Properties
    private let model: ScriptedSempThreadScreenModel
    private let page: ShownPage
    private let scrollView: NSScrollView
    private static let entries = (0..<30).map { index in
        SempEntry(id: "m\(index)", role: index.isMultiple(of: 2) ? .user : .assistant, text: "Message \(index)")
    }

    var contentHeight: CGFloat { scrollView.documentView?.frame.height ?? 0 }
    var bottomBar: CGFloat { scrollView.contentInsets.bottom }
    var offset: CGFloat { scrollView.contentView.bounds.minY }
    /// How far the end of the last message is below the top of the bar.
    var distanceToEnd: CGFloat { contentHeight + bottomBar - scrollView.contentView.bounds.maxY }
    var composer: NSTextView? { page.views(SempFieldTextView.self).first }

    // MARK: - Init
    init(placement: MacPagePlacement) async throws {
        let model = ScriptedSempThreadScreenModel(state: Self.state([]))
        let models = ScriptedScreenModelFactory()
        models.sempThread = { _, _, _, _, _ in model }
        let page = try ShownPage(MacSempPages.view(for: .semp(.latest), models: models), placement: placement)
        let timeline = { page.views(NSScrollView.self).first { ($0.documentView?.frame.height ?? 0) > 1_000 } }
        await page.until { model.observations > 0 && timeline() != nil }
        self.model = model
        self.page = page
        scrollView = try XCTUnwrap(timeline())
        await settle()
    }

    // MARK: - Methods
    func answer(lines: Int) {
        let steps = (0..<lines).map {
            SempStepLine(id: "s\($0)", state: .running, title: "Step \($0)", summary: nil, durationMs: nil)
        }
        let run = SempRunChip(
            runId: "r", messageId: "a", stepCount: lines, durationMs: 0, state: .ok, expanded: true,
            stepsPhase: .ready, steps: steps
        )
        model.publish(Self.state([SempEntry(id: "a", role: .assistant, text: nil, replyPhase: .working, run: run)]))
    }

    /// Turns the wheel, since only what a person does counts as scrolling.
    func scroll(by distance: CGFloat) async throws {
        let wheel = try XCTUnwrap(CGEvent(
            scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 1, wheel1: Int32(-distance), wheel2: 0, wheel3: 0
        ))
        scrollView.scrollWheel(with: try XCTUnwrap(NSEvent(cgEvent: wheel)))
        await settle()
    }

    func settle() async { try? await Task.sleep(for: .milliseconds(400)) }

    func until(_ condition: () -> Bool) async { await page.until(condition) }

    func close() { page.close() }

    private static func state(_ added: [SempEntry]) -> SempThreadState {
        SempThreadState(phase: .ready, threadId: "t", entries: entries + added)
    }
}
