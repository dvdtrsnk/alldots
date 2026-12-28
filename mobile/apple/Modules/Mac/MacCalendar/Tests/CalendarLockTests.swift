import CoreKit
@testable import MacCalendar
import MacKit
import XCTest

@MainActor
final class CalendarLockTests: XCTestCase {

    private let today = CalDay(year: 2026, month: 12, day: 22)

    func testALockedEventOffersCopyAloneAndSaysWhy() throws {
        let defaults = try XCTUnwrap(UserDefaults(suiteName: "CalendarLockTests"))
        defaults.removePersistentDomain(forName: "CalendarLockTests")
        let cases: [(lock: EventLock?, editable: Bool, copyable: Bool, keys: Set<String>)] = [
            (nil, true, true, ["x", "c", "d"]),
            (.organizedByOthers, false, true, ["c"]),
            (.readOnlyCalendar, false, true, ["c"]),
            (.guestsInvited, false, true, ["c"]),
            // A viewer of the shared project.
            (nil, false, false, []),
            (.organizedByOthers, false, false, [])
        ]
        for (lock, editable, copyable, keys) in cases {
            let item = CalendarItem(
                id: "a", kind: .event, title: "Trip", color: "", date: today.key, allDay: false, startMinutes: 600,
                endMinutes: 660, hasEnd: true, editable: editable, calendarLock: lock, copyable: copyable
            )
            let board = CalendarBoard(
                place: MacCalendarPlace(mode: .week),
                model: ScriptedCalendarScreenModel(
                    state: CalendarState(phase: .content, selectedDay: today.key, today: today.key)
                ),
                defaults: defaults, desk: CalendarDesk()
            )
            let menu = try XCTUnwrap(board.menu(for: .item(item, day: today)))
            let message = "lock \(String(describing: lock)), editable \(editable), copyable \(copyable)"
            XCTAssertEqual(Set(menu.items.map(\.keyEquivalent)).subtracting([""]), keys, message)
            XCTAssertEqual(menu.items.first?.title == lock?.macText, lock != nil, message)
            XCTAssertEqual(menu.items.first?.isEnabled, lock == nil, message)
        }
    }

    func testTheThreeLocksEachKeepTheEditorFromChanging() {
        for editable in [true, false] {
            for readOnly in [true, false] {
                for bindingReadOnly in [true, false] {
                    let item = CalendarItem(
                        id: "a", kind: .event, title: "Trip", color: "", date: today.key, allDay: false,
                        startMinutes: 600, endMinutes: 660, hasEnd: true, editable: editable
                    )
                    var details = ItemDetailsState(phase: .content, kind: .event, readOnly: readOnly)
                    details.bindingReadOnly = bindingReadOnly
                    XCTAssertEqual(
                        item.isEditable(in: details), editable && !readOnly && !bindingReadOnly,
                        "\(editable) \(readOnly) \(bindingReadOnly)"
                    )
                }
            }
        }
    }
}
