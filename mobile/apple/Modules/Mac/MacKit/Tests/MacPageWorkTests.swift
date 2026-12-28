import AppKit
import DesignSystem
@testable import MacKit
import SwiftUI
import XCTest

/// What is typed and what is on its way before the app ends.
@MainActor
final class MacPageWorkTests: XCTestCase {

    // MARK: - Properties
    private var asked = 0

    // MARK: - Tests
    func testTheTextsAreSentNewestFirstAndNothingIsAskedOnceTheyAreSaved() async {
        let work = work(leaves: false)
        let page = MacEditing(work: work), popover = MacEditing(work: work), closed = MacEditing(work: work)
        XCTAssertFalse(work.hasWork)
        var sent: [String] = []
        var isWriting = false
        page.save = {
            sent.append("page")
            isWriting = true
            work.keep(while: { isWriting })
            Task { isWriting = false }
        }
        popover.save = { sent.append("popover") }
        XCTAssertTrue(work.hasWork)
        let ends = await work.finish()
        XCTAssertTrue(ends)
        XCTAssertFalse(isWriting)
        XCTAssertEqual(sent, ["popover", "page"])
        XCTAssertNil(closed.save)
        XCTAssertEqual(asked, 0)
    }

    func testThePersonDecidesAboutAWriteThatIsRefusedOrNotAnswered() async throws {
        for (isAnswered, leaves) in [(true, true), (true, false), (false, true), (false, false)] {
            asked = 0
            let work = work(leaves: leaves)
            var isWriting = true
            work.keep(while: { isWriting }, isRefused: { true })
            if isAnswered { Task { isWriting = false } }
            let ends = await work.finish()
            XCTAssertEqual(ends, leaves)
            XCTAssertEqual(asked, 1)
            isWriting = false
            for _ in 0..<100 where work.hasWork { try await Task.sleep(for: .milliseconds(20)) }
            XCTAssertFalse(work.hasWork)
        }
    }

    func testAWriteThatTheModelReportsATurnLaterIsWaitedForToo() async {
        let work = work(leaves: true)
        var isWriting = false
        Task { isWriting = true }
        work.keep(while: { isWriting }, isRefused: { true })
        XCTAssertTrue(work.hasWork)
        Task {
            try? await Task.sleep(for: .milliseconds(200))
            isWriting = false
        }
        _ = await work.finish()
        XCTAssertFalse(isWriting)
        XCTAssertEqual(asked, 1)
    }

    func testARefusalFromBeforeIsNotAskedAboutAgain() async {
        let work = work(leaves: false)
        var isWriting = true
        let kept = work.keep(while: { isWriting }, isRefused: { true })
        isWriting = false
        await kept.value
        await work.keep(while: { false }, isRefused: { true }).value
        let ends = await work.finish()
        XCTAssertTrue(ends)
        XCTAssertEqual(asked, 0)
    }

    func testAViewSavesBeforeTheEndOnlyWhileItIsShown() async throws {
        var saved = 0
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 90, height: 90), styleMask: [], backing: .buffered, defer: false
        )
        window.isReleasedWhenClosed = false
        let host = NSHostingView(rootView: Page(isShown: true) { saved += 1 })
        window.contentView = host
        host.layoutSubtreeIfNeeded()
        try await Task.sleep(for: .milliseconds(100))
        _ = await MacPageWork.shared.finish()
        XCTAssertEqual(saved, 1)
        host.rootView = Page(isShown: false) { saved += 1 }
        host.layoutSubtreeIfNeeded()
        try await Task.sleep(for: .milliseconds(300))
        XCTAssertEqual(saved, 2)
        _ = await MacPageWork.shared.finish()
        XCTAssertEqual(saved, 2)
    }

    // MARK: - Helpers
    private func work(leaves: Bool) -> MacPageWork {
        MacPageWork(patience: .milliseconds(500)) { [self] in
            asked += 1
            return leaves
        }
    }

    private struct Page: View {

        let isShown: Bool
        let save: () -> Void

        var body: some View { VStack { if isShown { Text(verbatim: "Draft").macSavesOnLeaving(save) } } }
    }

    func testAWriteOnItsWayIsWritingUntilItEnds() async throws {
        let work = work(leaves: false)
        XCTAssertFalse(work.isWriting)
        var isWriting = true
        work.keep(while: { isWriting })
        XCTAssertTrue(work.isWriting)
        isWriting = false
        for _ in 0..<300 where work.isWriting { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertFalse(work.isWriting)
    }

    func testAnOpenPopoverHoldsThePageItHangsOn() async throws {
        let hold = ScreenHold()
        let popover = OpenPopover()
        let shown = ShownView(
            PopoverView(popover: popover).environment(\.screenHold, hold), size: CGSize(width: 300, height: 200)
        )
        defer { shown.close() }
        for (isShown, isHeld) in [(true, true), (false, false)] {
            popover.isShown = isShown
            await shown.until { hold.isHeld == isHeld }
            XCTAssertEqual(hold.isHeld, isHeld)
        }
    }
}

@MainActor
private final class OpenPopover: ObservableObject {

    @Published var isShown = false
}

private struct PopoverView: View {

    @ObservedObject var popover: OpenPopover

    var body: some View {
        Text(verbatim: "Plan").macPopover(isPresented: $popover.isShown) { Text(verbatim: "Edit") }
    }
}
