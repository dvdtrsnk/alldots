import SharedSDK
import XCTest

@testable import CoreKit

/// Every branch of the agenda's bridge, with the Kotlin values it maps.
@MainActor
final class CalendarAgendaMappingTests: XCTestCase {

    private typealias Model = SharedCalendarAgendaScreenModel

    func testTheStateMapsItsDaysEntriesAndFurtherPage() {
        let entry = SharedSDK.CalendarAgendaEntry(
            id: "e1", kind: .event, title: "Meeting", timeFrom: "14:00", timeTo: "15:00",
            allDay: false, done: false, place: "Praha", missed: true
        )
        let state = SharedSDK.CalendarAgendaState(
            phase: .content,
            failure: nil,
            days: [SharedSDK.CalendarAgendaDay(day: "2026-11-16", entries: [entry])],
            hasMore: true,
            loadingMore: true,
            moreFailure: SharedSDK.Failed(kind: .unavailable),
            searchPhase: .results,
            searchFailure: nil,
            matches: [SharedSDK.CalendarAgendaDay(day: "2026-10-01", entries: [entry])]
        )
        XCTAssertEqual(
            Model.state(state),
            CoreKit.CalendarAgendaState(
                phase: .content,
                days: [
                    CoreKit.CalendarAgendaDay(day: "2026-11-16", entries: [
                        CoreKit.CalendarAgendaEntry(
                            id: "e1", kind: .event, title: "Meeting", timeFrom: "14:00", timeTo: "15:00",
                            allDay: false, done: false, place: "Praha", missed: true
                        )
                    ])
                ],
                hasMore: true,
                loadingMore: true,
                moreFailure: CoreKit.Failed(kind: .unavailable),
                searchPhase: .results,
                matches: [
                    CoreKit.CalendarAgendaDay(day: "2026-10-01", entries: [
                        CoreKit.CalendarAgendaEntry(
                            id: "e1", kind: .event, title: "Meeting", timeFrom: "14:00", timeTo: "15:00",
                            allDay: false, done: false, place: "Praha", missed: true
                        )
                    ])
                ]
            )
        )
    }

    func testEveryPhaseAndKindMaps() {
        XCTAssertEqual(Model.phase(.loading, failure: nil), .loading)
        XCTAssertEqual(Model.phase(.content, failure: nil), .content)
        XCTAssertEqual(Model.phase(.error, failure: .unauthorized), .failure(.unauthorized))
        XCTAssertEqual(Model.phase(.error, failure: nil), .failure(nil))
        XCTAssertEqual(Model.kind(.event), .event)
        XCTAssertEqual(Model.kind(.task), .task)
        XCTAssertEqual(Model.searchPhase(.idle, failure: nil), .idle)
        XCTAssertEqual(Model.searchPhase(.searching, failure: nil), .searching)
        XCTAssertEqual(Model.searchPhase(.results, failure: nil), .results)
        XCTAssertEqual(Model.searchPhase(.empty, failure: nil), .empty)
        XCTAssertEqual(Model.searchPhase(.error, failure: .unavailable), .failure(.unavailable))
        XCTAssertEqual(Model.searchPhase(.error, failure: nil), .failure(nil))
    }

    func testActionsAndTheEffectMap() throws {
        XCTAssertTrue(Model.action(.retry) is SharedSDK.CalendarAgendaActionRetry)
        XCTAssertTrue(Model.action(.loadMore) is SharedSDK.CalendarAgendaActionLoadMore)
        let search = try XCTUnwrap(Model.action(.search("k07")) as? SharedSDK.CalendarAgendaActionSearch)
        XCTAssertEqual(search.text, "k07")
        let open = try XCTUnwrap(Model.action(.open(id: "e1")) as? SharedSDK.CalendarAgendaActionOpen)
        XCTAssertEqual(open.id, "e1")
        XCTAssertEqual(
            Model.effect(SharedSDK.CalendarAgendaEffectOpenDetails(kind: .task, id: "t1")),
            .openDetails(kind: .task, id: "t1")
        )
    }

    func testTheRealViewModelClosesWithItsBridge() throws {
        var model: SharedCalendarAgendaScreenModel? = try XCTUnwrap(
            isolatedFactory().makeCalendarAgenda(from: "2026-11-16") as? SharedCalendarAgendaScreenModel
        )
        let lease = try XCTUnwrap(model?.lease)
        XCTAssertFalse(lease.isClosed)
        model = nil
        XCTAssertTrue(lease.isClosed)
    }
}
