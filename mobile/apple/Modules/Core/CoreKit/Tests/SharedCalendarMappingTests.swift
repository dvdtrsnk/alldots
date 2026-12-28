import SharedSDK
import XCTest

@testable import CoreKit

/// Checks every branch of the calendar bridge's state, action and effect mappings with Kotlin values built here.
@MainActor
final class SharedCalendarMappingTests: XCTestCase {

    // MARK: - Phases and zoom
    func testStateMapsEveryPhase() {
        XCTAssertEqual(SharedCalendarScreenModel.state(CalendarKotlin.state(.loading)).phase, .loading)
        XCTAssertEqual(SharedCalendarScreenModel.state(CalendarKotlin.state(.content)).phase, .content)
        XCTAssertEqual(
            SharedCalendarScreenModel.state(CalendarKotlin.state(.error, failure: .unauthorized)).phase,
            .failure(.unauthorized)
        )
        XCTAssertEqual(SharedCalendarScreenModel.state(CalendarKotlin.state(.error)).phase, .failure(nil))
    }

    func testStateMapsEveryZoom() {
        XCTAssertEqual(SharedCalendarScreenModel.state(CalendarKotlin.state(.content, zoom: .year)).zoom, .year)
        XCTAssertEqual(SharedCalendarScreenModel.state(CalendarKotlin.state(.content, zoom: .month)).zoom, .month)
        XCTAssertEqual(SharedCalendarScreenModel.state(CalendarKotlin.state(.content, zoom: .day)).zoom, .day)
    }

    func testStateMapsTheScalarsTheGridAndTheYear() {
        let state = SharedCalendarScreenModel.state(CalendarKotlin.state(.content, problemFailure: .rejected))
        XCTAssertEqual(state.selectedDay, "2026-10-16")
        XCTAssertEqual(state.today, "2026-10-15")
        XCTAssertEqual(state.nowMinutes, 804)
        XCTAssertEqual(state.timezone, "Europe/Prague")
        XCTAssertEqual(state.monthGrid, ["2026-09-28", "2026-09-29"])
        XCTAssertEqual(state.months, [CoreKit.CalendarMonthState(year: 2026, month: 10, leading: 3, length: 31)])
        XCTAssertEqual(state.pendingInvitations, 3)
        XCTAssertEqual(state.selectedItemId, "e1")
        XCTAssertTrue(state.busy)
        XCTAssertTrue(state.problem)
        XCTAssertEqual(state.problemFailure, .rejected)
        XCTAssertNil(SharedCalendarScreenModel.state(CalendarKotlin.state(.content)).problemFailure)
    }

    // MARK: - Days and items
    func testAnEntryThatCannotBeChangedMayStillBeCopied() {
        let day = SharedSDK.CalendarDayState(
            date: "2026-10-16", items: [CalendarKotlin.item(copyable: true)], sleepEvening: nil, sleepMorning: nil
        )
        let state = SharedCalendarScreenModel.state(CalendarKotlin.state(.content, days: [day]))
        let mapped = state.days.first?.items.first
        XCTAssertEqual(mapped?.editable, false)
        XCTAssertEqual(mapped?.copyable, true)
    }

    func testStateMapsADayWithItsItemsAndSleep() {
        let task = SharedSDK.CalendarEventTask(
            id: "t1", title: "Agenda", state: .doneElsewhere, note: "Review", skipped: true
        )
        let day = SharedSDK.CalendarDayState(
            date: "2026-10-16",
            items: [CalendarKotlin.item(tasks: [task], trace: .movedToEvent)],
            sleepEvening: CalendarKotlin.sleep(),
            sleepMorning: nil
        )
        let state = SharedCalendarScreenModel.state(CalendarKotlin.state(.content, days: [day]))
        let mapped = state.days.first
        XCTAssertEqual(mapped?.date, "2026-10-16")
        XCTAssertEqual(mapped?.sleepEvening?.night, "2026-10-15")
        XCTAssertEqual(mapped?.sleepEvening?.fromMinutes, 1380)
        XCTAssertEqual(mapped?.sleepEvening?.toMinutes, 1440)
        XCTAssertEqual(mapped?.sleepEvening?.prepMinutes, 1350)
        XCTAssertNil(mapped?.sleepMorning)
        let item = mapped?.items.first
        XCTAssertEqual(item?.id, "e1")
        XCTAssertEqual(item?.key, "series@2026-10-16")
        XCTAssertEqual(item?.title, "Meeting")
        XCTAssertEqual(item?.color, "#007AFF")
        XCTAssertEqual(item?.endDate, "2026-10-18")
        XCTAssertEqual(item?.startMinutes, 600)
        XCTAssertEqual(item?.endMinutes, 660)
        XCTAssertEqual(item?.column, 1)
        XCTAssertEqual(item?.columns, 3)
        XCTAssertEqual(item?.depth, 2)
        XCTAssertEqual(item?.place, "Office")
        XCTAssertEqual(item?.hostEventTitle, "Review")
        XCTAssertEqual(item?.carriedFrom, "2026-10-14")
        XCTAssertEqual(item?.traceNote, "2026-10-15")
        XCTAssertEqual(item?.timeFrom, 600)
        XCTAssertEqual(item?.timeTo, 660)
        XCTAssertEqual(item?.trace, .movedToEvent)
        XCTAssertEqual(
            item?.tasks,
            [CoreKit.CalendarEventTask(id: "t1", title: "Agenda", state: .doneElsewhere, note: "Review", skipped: true)]
        )
        XCTAssertEqual(
            [item?.hasEnd, item?.done, item?.missed, item?.skipped, item?.tentative, item?.editable],
            [true, true, true, true, true, false]
        )
    }

    func testAnAllDayItemHasNoTimes() {
        let day = SharedSDK.CalendarDayState(
            date: "2026-10-16", items: [CalendarKotlin.item(allDay: true, start: nil, end: nil)],
            sleepEvening: nil, sleepMorning: CalendarKotlin.sleep()
        )
        let state = SharedCalendarScreenModel.state(CalendarKotlin.state(.content, days: [day]))
        XCTAssertNil(state.days.first?.items.first?.startMinutes)
        XCTAssertNil(state.days.first?.items.first?.endMinutes)
        XCTAssertEqual(state.days.first?.items.first?.allDay, true)
        XCTAssertNotNil(state.days.first?.sleepMorning)
    }

    func testAnItemSaysWhichCalendarLockKeepsIt() {
        let day = SharedSDK.CalendarDayState(
            date: "2026-10-16",
            items: [CalendarKotlin.item(), CalendarKotlin.item(calendarLock: .guestsInvited)],
            sleepEvening: nil, sleepMorning: nil
        )
        let state = SharedCalendarScreenModel.state(CalendarKotlin.state(.content, days: [day]))
        XCTAssertEqual(state.days.first?.items.map(\.calendarLock), [nil, .guestsInvited])
    }

    func testAnItemSaysThatAViewerClicksNothingOfIt() {
        let day = SharedSDK.CalendarDayState(
            date: "2026-10-16", items: [CalendarKotlin.item(), CalendarKotlin.item(spaceId: "s")],
            sleepEvening: nil, sleepMorning: nil
        )
        let state = SharedCalendarScreenModel.state(CalendarKotlin.state(.content, days: [day]))
        XCTAssertEqual(state.days.first?.items.map(\.onlyReads), [false, true])
    }

    func testItemKindsMapOneToOne() {
        let kinds: [SharedSDK.CalendarItemKind] = [.event, .task, .birthday, .holiday, .sleep, .trace]
        let mapped = kinds.map { CoreKit.CalendarItemKind($0) }
        XCTAssertEqual(mapped, [.event, .task, .birthday, .holiday, .sleep, .trace])
    }

    func testTaskStatesInAnEventMapOneToOne() {
        let states: [SharedSDK.CalendarTaskInEvent] = [.open, .missed, .done, .doneElsewhere, .moved]
        XCTAssertEqual(states.map { CoreKit.CalendarTaskInEvent($0) }, [.open, .missed, .done, .doneElsewhere, .moved])
    }

    // MARK: - Drag, clipboard and delete
    func testStateMapsTheDragTheClipboardAndTheDelete() {
        let drag = SharedSDK.CalendarDrag(
            itemId: "e1", date: "2026-10-17", allDay: false, startMinutes: KotlinInt(int: 900),
            endMinutes: KotlinInt(int: 960), intoEventId: "e2", committing: true, endDate: "2026-10-18"
        )
        let state = SharedCalendarScreenModel.state(CalendarKotlin.state(
            .content,
            drag: drag,
            clipboard: SharedSDK.CalendarClipboard(mode: .copied, title: "Meeting")
        ))
        XCTAssertEqual(
            state.drag,
            CoreKit.CalendarDrag(
                itemId: "e1", date: "2026-10-17", allDay: false, startMinutes: 900, endMinutes: 960,
                intoEventId: "e2", committing: true, endDate: "2026-10-18"
            )
        )
        XCTAssertEqual(state.clipboard, CoreKit.CalendarClipboard(mode: .copied, title: "Meeting"))
    }

    func testTheCutClipboardMode() {
        let state = SharedCalendarScreenModel.state(CalendarKotlin.state(
            .content, clipboard: SharedSDK.CalendarClipboard(mode: .cut, title: "x")
        ))
        XCTAssertEqual(state.clipboard?.mode, .cut)
        XCTAssertNil(state.drag)
    }

    // MARK: - Actions
    func testNavigationActionsMapEveryCase() throws {
        XCTAssertTrue(SharedCalendarScreenModel.action(.navigation(.retry)) is SharedSDK.CalendarActionNavigationRetry)
        XCTAssertTrue(
            SharedCalendarScreenModel.action(.navigation(.refresh)) is SharedSDK.CalendarActionNavigationRefresh
        )
        XCTAssertTrue(
            SharedCalendarScreenModel.action(.navigation(.goToday)) is SharedSDK.CalendarActionNavigationGoToday
        )
        let show = try XCTUnwrap(
            SharedCalendarScreenModel.action(.navigation(.show(zoom: .month, day: "2026-10-16")))
                as? SharedSDK.CalendarActionNavigationShow
        )
        XCTAssertEqual(show.zoom, .month)
        XCTAssertEqual(show.day, "2026-10-16")
        let page = try XCTUnwrap(
            SharedCalendarScreenModel.action(.navigation(.page(steps: -2))) as? SharedSDK.CalendarActionNavigationPage
        )
        XCTAssertEqual(page.steps, -2)
    }

    func testZoomsMapBackToKotlin() {
        XCTAssertEqual(CoreKit.CalendarZoom.year.shared, .year)
        XCTAssertEqual(CoreKit.CalendarZoom.month.shared, .month)
        XCTAssertEqual(CoreKit.CalendarZoom.day.shared, .day)
    }

    func testTheSkipGestureMapsToItsKotlinAction() {
        let skip = SharedCalendarScreenModel.action(.gesture(.skipTask(itemId: "c", inEventId: "e")))
        let skipped = skip as? SharedSDK.CalendarActionGestureSkipTask
        XCTAssertEqual([skipped?.itemId, skipped?.inEventId], ["c", "e"])
        let pull = SharedCalendarScreenModel.action(
            .gesture(.pullFromEvent(itemId: "c", day: "2026-10-17", rawStart: 540, overAllDayRow: false))
        )
        let pulled = pull as? SharedSDK.CalendarActionGesturePullFromEvent
        XCTAssertEqual([pulled?.itemId, pulled?.day], ["c", "2026-10-17"])
        XCTAssertEqual(pulled?.rawStart, 540)
        let move = SharedCalendarScreenModel.action(.gesture(.moveToEvent(itemId: "c", eventId: "e")))
        let moved = move as? SharedSDK.CalendarActionGestureMoveToEvent
        XCTAssertEqual([moved?.itemId, moved?.eventId], ["c", "e"])
    }

    func testGestureActionsMapEveryCase() throws {
        typealias Model = SharedCalendarScreenModel
        XCTAssertEqual((Model.action(.gesture(.tap(itemId: "a"))) as? SharedSDK.CalendarActionGestureTap)?.itemId, "a")
        XCTAssertTrue(Model.action(.gesture(.tapBackground)) is SharedSDK.CalendarActionGestureTapBackground)
        XCTAssertEqual(
            (Model.action(.gesture(.select(itemId: "b"))) as? SharedSDK.CalendarActionGestureSelect)?.itemId,
            "b"
        )
        XCTAssertEqual(
            (
                Model.action(.gesture(.toggleDone(itemId: "c", inEventId: nil)))
                    as? SharedSDK.CalendarActionGestureToggleDone
            )?.itemId, "c"
        )
        let move = try XCTUnwrap(
            Model.action(
                .gesture(
                    .dragMove(itemId: "d", day: "2026-10-17", rawStart: 905, overAllDayRow: true, overEventId: "e")
                )
            )
                as? SharedSDK.CalendarActionGestureDragMove
        )
        XCTAssertEqual([move.itemId, move.day, move.overEventId], ["d", "2026-10-17", "e"])
        XCTAssertEqual(move.rawStart, 905)
        XCTAssertTrue(move.overAllDayRow)
        try checkPointerDrags()
        let resize = try XCTUnwrap(
            Model.action(
                .gesture(.dragResize(itemId: "f", edge: .end, rawMinutes: 700))
            ) as? SharedSDK.CalendarActionGestureDragResize
        )
        XCTAssertEqual(resize.edge, .end)
        XCTAssertEqual(resize.rawMinutes, 700)
        let start = try XCTUnwrap(
            Model.action(
                .gesture(.dragResize(itemId: "f", edge: .start, rawMinutes: 1))
            ) as? SharedSDK.CalendarActionGestureDragResize
        )
        XCTAssertEqual(start.edge, .start)
        XCTAssertEqual(
            (Model.action(.gesture(.endDrag(commit: true))) as? SharedSDK.CalendarActionGestureEndDrag)?.commit,
            true
        )
        let toDay = try XCTUnwrap(
            Model.action(
                .gesture(.moveToDay(itemId: "g", day: "2026-10-20"))
            ) as? SharedSDK.CalendarActionGestureMoveToDay
        )
        XCTAssertEqual([toDay.itemId, toDay.day], ["g", "2026-10-20"])
    }

    func testEditActionsMapEveryCase() throws {
        typealias Model = SharedCalendarScreenModel
        XCTAssertEqual((Model.action(.edit(.cut(itemId: "a"))) as? SharedSDK.CalendarActionEditCut)?.itemId, "a")
        XCTAssertEqual((Model.action(.edit(.copy(itemId: "b"))) as? SharedSDK.CalendarActionEditCopy)?.itemId, "b")
        XCTAssertEqual(
            (Model.action(.edit(.duplicate(itemId: "c"))) as? SharedSDK.CalendarActionEditDuplicate)?.itemId,
            "c"
        )
        let paste = try XCTUnwrap(
            Model.action(
                .edit(.paste(day: "2026-10-17", rawStart: 540, allDay: true))
            ) as? SharedSDK.CalendarActionEditPaste
        )
        XCTAssertEqual([paste.day], ["2026-10-17"])
        XCTAssertEqual(paste.rawStart, 540)
        XCTAssertTrue(paste.allDay)
        XCTAssertEqual((Model.action(.edit(.delete(itemId: "d"))) as? SharedSDK.CalendarActionEditDelete)?.itemId, "d")
        XCTAssertTrue(Model.action(.edit(.dismissProblem)) is SharedSDK.CalendarActionEditDismissProblem)
    }

    func testOpenActionsMapEveryCase() {
        typealias Model = SharedCalendarScreenModel
        XCTAssertTrue(Model.action(.open(.calendars)) is SharedSDK.CalendarActionOpenCalendars)
        XCTAssertTrue(Model.action(.open(.invitations)) is SharedSDK.CalendarActionOpenInvitations)
        XCTAssertEqual((Model.action(.open(.newItem(day: "d"))) as? SharedSDK.CalendarActionOpenNewItem)?.day, "d")
        XCTAssertEqual((Model.action(.open(.sleep(night: "n"))) as? SharedSDK.CalendarActionOpenSleep)?.night, "n")
        XCTAssertEqual((Model.action(.open(.agenda(day: "d"))) as? SharedSDK.CalendarActionOpenAgenda)?.day, "d")
    }

    // MARK: - Effects
    func testEffectsMapEveryCase() {
        typealias Model = SharedCalendarScreenModel
        let open = SharedSDK.CalendarEffectOpenDetails(itemId: "e1", kind: .task, day: "2026-10-16", spaceId: nil)
        XCTAssertEqual(Model.effect(open), .openDetails(itemId: "e1", kind: .task, day: "2026-10-16"))
        XCTAssertEqual(Model.effect(SharedSDK.CalendarEffectOpenCalendars.shared), .openCalendars)
        XCTAssertEqual(Model.effect(SharedSDK.CalendarEffectOpenInvitations.shared), .openInvitations)
        XCTAssertEqual(
            Model.effect(SharedSDK.CalendarEffectOpenNewItem(day: "d", startMinutes: nil)),
            .openNewItem(day: "d")
        )
        XCTAssertEqual(Model.effect(SharedSDK.CalendarEffectOpenSleep(night: "n")), .openSleep(night: "n"))
        XCTAssertEqual(Model.effect(SharedSDK.CalendarEffectOpenAgenda(day: "d")), .openAgenda(day: "d"))
    }
}

// MARK: - Trace outcomes
extension SharedCalendarMappingTests {

    func testTraceOutcomesMapOneToOne() {
        let outcomes: [SharedSDK.CalendarTraceOutcome] = [.carried, .done, .wontDoOn, .movedToEvent, .missed]
        XCTAssertEqual(
            outcomes.map { CoreKit.CalendarTraceOutcome($0) },
            [.carried, .done, .wontDoOn, .movedToEvent, .missed]
        )
    }
}

// MARK: - Spaces
extension SharedCalendarMappingTests {

    func testStateMapsTheSpacesLeftOutAndTheSpaceOfAnItem() {
        let day = SharedSDK.CalendarDayState(
            date: "2026-10-16",
            items: [CalendarKotlin.item(), CalendarKotlin.item(id: "e2", key: "s1:e2", spaceId: "s1")],
            sleepEvening: nil, sleepMorning: nil
        )
        let state = SharedCalendarScreenModel.state(
            CalendarKotlin.state(.content, days: [day], unavailableSpaces: ["Family", "Team"])
        )
        XCTAssertEqual(state.unavailableSpaces, ["Family", "Team"])
        XCTAssertEqual(state.days.first?.items.map(\.spaceId), [nil, "s1"])
        XCTAssertEqual(state.days.first?.items.map(\.key), ["series@2026-10-16", "s1:e2"])
    }

    func testTheEffectOfASpaceItemNamesItsSpace() {
        let open = SharedSDK.CalendarEffectOpenDetails(itemId: "e1", kind: .event, day: "2026-10-16", spaceId: "s1")
        XCTAssertEqual(
            SharedCalendarScreenModel.effect(open),
            .openDetails(itemId: "e1", kind: .event, day: "2026-10-16", spaceId: "s1")
        )
    }
}

// MARK: - Pointer drags
private extension SharedCalendarMappingTests {

    func checkPointerDrags() throws {
        let copy = SharedCalendarScreenModel.action(
            .edit(.copyTo(itemId: "g", day: "2026-10-18", rawStart: 30, allDay: true))
        ) as? SharedSDK.CalendarActionEditCopyTo
        XCTAssertEqual([copy?.itemId, copy?.day], ["g", "2026-10-18"])
        XCTAssertEqual(copy?.rawStart, 30)
        XCTAssertEqual(copy?.allDay, true)
        let paste = SharedCalendarScreenModel.action(.edit(.pasteAt(day: "2026-10-18", rawStart: 45)))
        XCTAssertEqual((paste as? SharedSDK.CalendarActionEditPasteAt)?.rawStart, 45)
        let timed = try XCTUnwrap(
            SharedCalendarScreenModel.action(.gesture(.dragToDay(itemId: "g", day: "2026-10-18", rawStart: 610)))
                as? SharedSDK.CalendarActionGestureDragToDay
        )
        XCTAssertEqual([timed.itemId, timed.day], ["g", "2026-10-18"])
        XCTAssertEqual(timed.rawStart, 610)
        let whole = SharedCalendarScreenModel.action(
            .gesture(.dragToDay(itemId: "g", day: "2026-10-18", rawStart: nil))
        )
        XCTAssertNil(try XCTUnwrap(whole as? SharedSDK.CalendarActionGestureDragToDay).rawStart)
        let edge = try XCTUnwrap(
            SharedCalendarScreenModel.action(
                .gesture(.dragEdge(itemId: "g", edge: .start, day: "2026-10-18", rawMinutes: 45))
            ) as? SharedSDK.CalendarActionGestureDragEdge
        )
        XCTAssertEqual([edge.itemId, edge.day], ["g", "2026-10-18"])
        XCTAssertEqual(edge.edge, .start)
        XCTAssertEqual(edge.rawMinutes, 45)
        let days = SharedCalendarScreenModel.action(
            .gesture(.dragEdge(itemId: "g", edge: .end, day: "2026-10-18", rawMinutes: nil))
        )
        XCTAssertNil(try XCTUnwrap(days as? SharedSDK.CalendarActionGestureDragEdge).rawMinutes)
    }
}
