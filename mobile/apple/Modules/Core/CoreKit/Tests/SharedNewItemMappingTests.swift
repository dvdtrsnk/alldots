import SharedSDK
import XCTest

@testable import CoreKit

/// Checks every branch of the mappings of the new item form.
@MainActor
final class SharedNewItemMappingTests: XCTestCase {

    // MARK: - New item
    func testNewItemMapsEveryPhase() {
        typealias Model = SharedNewItemScreenModel
        XCTAssertEqual(Model.state(CalendarKotlin.newItemState(.loading)).phase, .loading)
        XCTAssertEqual(Model.state(CalendarKotlin.newItemState(.editing)).phase, .editing)
        XCTAssertEqual(Model.state(CalendarKotlin.newItemState(.saving)).phase, .saving)
        XCTAssertEqual(Model.state(CalendarKotlin.newItemState(.failed, failure: .rejected)).phase, .failed(.rejected))
        XCTAssertEqual(Model.state(CalendarKotlin.newItemState(.failed)).phase, .failed(nil))
    }

    func testNewItemMapsTheGroupsTheirAccountsEveryQualifierAndTheDay() {
        let state = SharedNewItemScreenModel.state(CalendarKotlin.newItemState(.editing))
        let icloud = CoreKit.NewItemAccount(id: "m1", name: "iCloud", address: "david@tresnak.cc")
        XCTAssertEqual(
            state.groups,
            [
                CoreKit.NewItemCalendarGroup(
                    calendars: [
                        CoreKit.NewItemCalendar(
                            id: "c1", name: "Osobní", color: "#007AFF", isDefault: true, qualifier: .own
                        )
                    ]
                ),
                CoreKit.NewItemCalendarGroup(
                    account: icloud,
                    calendars: [
                        CoreKit.NewItemCalendar(
                            id: "g1", name: "Osobní", color: "#0B8043", account: icloud, qualifier: .accountName
                        ),
                        CoreKit.NewItemCalendar(
                            id: "g2", name: "Rodina", color: "#16A765", account: icloud, qualifier: .accountAddress
                        ),
                        CoreKit.NewItemCalendar(
                            id: "g3", name: "Work", color: "#16A765", account: icloud, qualifier: .unqualified
                        )
                    ]
                ),
                CoreKit.NewItemCalendarGroup(account: CoreKit.NewItemAccount(id: ""), calendars: []),
                CoreKit.NewItemCalendarGroup(
                    calendars: [
                        CoreKit.NewItemCalendar(
                            id: "s1c", name: "Shared", color: "#34C759", isDefault: true, qualifier: .space,
                            space: CoreKit.NewItemSpace(id: "s1", name: "Family")
                        )
                    ]
                )
            ]
        )
        XCTAssertEqual(state.calendars.map(\.id), ["c1", "g1", "g2", "g3", "s1c"])
        XCTAssertEqual(state.spaces, [CoreKit.NewItemSpace(id: "s1", name: "Family")])
        XCTAssertEqual(state.groups.map(\.space?.id), [nil, nil, nil, "s1"])
        XCTAssertEqual(state.defaultDay, "2026-10-17")
    }

    func testNewItemMapsTheProjects() {
        let garden = SharedSDK.ProjectRef(
            id: "p1", title: "Garden", color: "#34C759", parentId: "p0", ancestors: ["House"], spaceId: "s1",
            isShared: true, readOnly: false, eventColor: nil
        )
        let state = SharedNewItemScreenModel.state(CalendarKotlin.newItemState(.editing, projects: [garden]))
        XCTAssertEqual(
            state.projects,
            [
                CoreKit.ProjectRef(
                    id: "p1", title: "Garden", color: "#34C759", parentId: "p0", ancestors: ["House"], spaceId: "s1",
                    isShared: true
                )
            ]
        )
        XCTAssertEqual(SharedNewItemScreenModel.state(CalendarKotlin.newItemState(.editing)).projects, [])
        XCTAssertNil(SharedNewItemScreenModel.state(CalendarKotlin.newItemState(.editing)).me)
        XCTAssertEqual(SharedNewItemScreenModel.state(CalendarKotlin.newItemState(.editing, me: "u1")).me, "u1")
    }

    func testNewItemActionsAndEffectMap() throws {
        typealias Model = SharedNewItemScreenModel
        XCTAssertTrue(Model.action(.edited) is SharedSDK.NewItemActionEdited)
        let draft = NewItemDraft(
            kind: .task, title: "Pay", day: "2026-10-17", timed: true, startMinutes: 840, hasEnd: true, endMinutes: 900,
            place: "x", calendarId: "c1"
        )
        let create = try XCTUnwrap(Model.action(.create(draft)) as? SharedSDK.NewItemActionCreate)
        XCTAssertEqual(create.kind, .task)
        XCTAssertEqual([create.title, create.day, create.place, create.calendarId], ["Pay", "2026-10-17", "x", "c1"])
        XCTAssertEqual([create.startMinutes, create.endMinutes], [840, 900])
        XCTAssertTrue(create.timed)
        XCTAssertTrue(create.hasEnd)
        let event = try XCTUnwrap(
            Model.action(.create(NewItemDraft(
                kind: .event, title: "T", day: "d", timed: false, startMinutes: 0, hasEnd: false,
                endMinutes: 0, place: "", calendarId: ""
            ))) as? SharedSDK.NewItemActionCreate
        )
        XCTAssertEqual(event.kind, .event)
        XCTAssertNil(event.alertMinutes)
        XCTAssertNil(event.travelMinutes)
        XCTAssertEqual(event.repeat, .never)
        XCTAssertEqual(event.projectId, "")
        XCTAssertNil(event.assignees)
        XCTAssertEqual(
            Model.effect(SharedSDK.NewItemEffectCreated(itemId: "new1", spaceId: nil)), .created(itemId: "new1")
        )
        XCTAssertEqual(
            Model.effect(SharedSDK.NewItemEffectCreated(itemId: "new2", spaceId: "s1")),
            .created(itemId: "new2", spaceId: "s1")
        )
    }

    func testNewItemOptionsMap() throws {
        typealias Model = SharedNewItemScreenModel
        let draft = NewItemDraft(
            kind: .event, title: "Trip", day: "2026-10-17", timed: true, startMinutes: 600, hasEnd: true,
            endMinutes: 540, place: "", calendarId: "", endDay: "2026-10-19", notes: "Map", url: "https://x.cz",
            alertMinutes: 25, travelMinutes: 45, repeatRule: .weekly, flagged: true, repeatEnd: "2026-12-31",
            spaceId: "s1", projectId: "p1", assignees: ["u1", "u2"]
        )
        let create = try XCTUnwrap(Model.action(.create(draft)) as? SharedSDK.NewItemActionCreate)
        XCTAssertEqual([create.endDay, create.notes, create.url], ["2026-10-19", "Map", "https://x.cz"])
        XCTAssertEqual(create.repeatEnd, "2026-12-31")
        XCTAssertEqual(create.spaceId, "s1")
        XCTAssertEqual(create.projectId, "p1")
        XCTAssertEqual(create.assignees, ["u1", "u2"])
        XCTAssertEqual(create.alertMinutes?.intValue, 25)
        XCTAssertEqual(create.travelMinutes?.intValue, 45)
        XCTAssertTrue(create.flagged)
    }
}
