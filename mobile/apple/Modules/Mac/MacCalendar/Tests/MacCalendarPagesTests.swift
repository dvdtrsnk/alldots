import AppKit
import CoreKit
@testable import MacCalendar
import MacKit
import SwiftUI
import XCTest

@MainActor
final class MacCalendarPagesTests: XCTestCase {

    func testTheAreaShowsItsOwnPagesAndLeavesTheOthersToTheirAreas() {
        let models = ScriptedScreenModelFactory()
        XCTAssertNotNil(MacCalendarPages.view(for: .calendar(), models: models))
        XCTAssertNotNil(MacCalendarPages.view(for: .invitations, models: models))
        XCTAssertNil(MacCalendarPages.view(for: .habits, models: models))
    }

    func testOnlyAnEventIsMadeWithThePanelOfTheCalendar() {
        let models = ScriptedScreenModelFactory()
        XCTAssertNotNil(MacCalendarPages.quickCreate(.event(day: "2026-12-22", startMinutes: 600), models: models))
        XCTAssertNil(MacCalendarPages.quickCreate(.task(), models: models))
    }

    func testAClosedPageLetsGoOfItsSharedModels() async throws {
        let models = ScriptedScreenModelFactory()
        weak var calendar: ScriptedCalendarScreenModel?
        weak var list: ScriptedCalendarListScreenModel?
        models.calendar = { day in
            let model = ScriptedCalendarScreenModel(
                state: CalendarState(phase: .loading, selectedDay: day, today: day)
            )
            calendar = calendar ?? model
            return model
        }
        models.calendarList = {
            let model = ScriptedCalendarListScreenModel(state: CalendarListState(phase: .loading))
            list = model
            return model
        }
        let window = NSWindow(
            contentRect: CGRect(x: 0, y: 0, width: 900, height: 600), styleMask: .borderless, backing: .buffered,
            defer: true
        )
        window.isReleasedWhenClosed = false
        window.contentView = MacCalendarPages.view(for: .calendar(), models: models).map(NSHostingView.init)
        window.contentView?.layoutSubtreeIfNeeded()
        for _ in 0..<300 where (calendar?.observations ?? 0) == 0 { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertEqual(calendar?.observations, 1)
        window.contentView = nil
        for _ in 0..<300 where calendar != nil || list != nil { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertNil(calendar)
        XCTAssertNil(list)
    }
}
