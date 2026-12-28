import AppKit
import CoreKit
@testable import MacTasks
import SwiftUI
import XCTest

/// The answer to an invitation is clicked while it is marked already: for all events after one, or to send it again.
@MainActor
final class AttendanceAnswerBarTests: XCTestCase {

    // MARK: - Properties
    private var window: NSWindow!
    private var sent: [ItemDetailsAction] = []

    override func tearDown() async throws {
        window?.attachedSheet.map { window.endSheet($0) }
        window?.contentView = nil
        window?.close()
        window = nil
    }

    // MARK: - Tests
    func testTheMarkedAnswerOfOneEventIsSentAgain() async throws {
        try await clickMarkedAnswer(recurring: false)
        await until { !self.sent.isEmpty }
        XCTAssertEqual(sent, [.answerAttendance(.accept, onlyOccurrence: false)])
    }

    func testTheMarkedAnswerOfARecurringEventAsksAgain() async throws {
        try await clickMarkedAnswer(recurring: true)
        await until { self.window.attachedSheet != nil }
        XCTAssertNotNil(window.attachedSheet)
        XCTAssertEqual(sent, [])
    }

    // MARK: - Helpers
    private func clickMarkedAnswer(recurring: Bool) async throws {
        let attendance = ItemAttendance(
            organizer: nil, attendees: [], canRespond: true, recurring: recurring, answer: .accept
        )
        let bar = AttendanceAnswerBar(attendance: attendance) { [weak self] in self?.sent.append($0) }
        let host = NSHostingView(rootView: bar)
        let size = host.fittingSize
        window = NSWindow(
            contentRect: NSRect(origin: .zero, size: size), styleMask: .borderless, backing: .buffered, defer: false
        )
        window.isReleasedWhenClosed = false
        window.contentView = host
        window.orderFrontRegardless()
        try await Task.sleep(for: .milliseconds(100))
        // Accept is the first of the three.
        for type in [NSEvent.EventType.leftMouseDown, .leftMouseUp] {
            window.sendEvent(try XCTUnwrap(NSEvent.mouseEvent(
                with: type, location: NSPoint(x: size.width / 4, y: size.height / 2), modifierFlags: [],
                timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber, context: nil,
                eventNumber: 0, clickCount: 1, pressure: 1
            )))
            try await Task.sleep(for: .milliseconds(50))
        }
    }

    private func until(_ condition: () -> Bool) async {
        for _ in 0..<300 where !condition() { try? await Task.sleep(for: .milliseconds(10)) }
    }
}
