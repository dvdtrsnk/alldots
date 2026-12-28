import CoreKit
import XCTest

@testable import SharingFeature

@MainActor
final class SharingBlockedEventsTests: XCTestCase {

    // MARK: - Properties
    private let event = BlockingEvent(id: "e1", name: "Fence", date: "2027-02-03", account: "jana@example.com")

    // MARK: - Tests
    func testAFailedMoveSaysWhyInBothLanguages() throws {
        let cases: [(direction: ProjectTransferDirection, obstacle: ProjectTransferObstacle?, key: String)] = [
            (.share, nil, "sharing.failed.share"),
            (.share, .eventsNotSaved, "sharing.failed.share.events"),
            (.share, .calendarSignIn, "sharing.failed.share.events"),
            (.share, .storageFull, "sharing.failed.storageFull"),
            (.return, nil, "sharing.failed.return"),
            (.return, .eventsNotSaved, "sharing.failed.return.events"),
            (.return, .calendarSignIn, "sharing.failed.return.events"),
            (.return, .storageFull, "sharing.failed.storageFull")
        ]
        for language in ["en", "cs"] {
            let texts = try bundle(language)
            for row in cases {
                let value = texts.localizedString(forKey: row.key, value: "MISSING", table: nil)
                XCTAssertNotEqual(value, "MISSING", "\(language) \(row.key)")
                XCTAssertEqual(
                    SharingFailedSection.text(row.direction, obstacle: row.obstacle, bundle: texts),
                    value,
                    "\(language) \(row.direction) \(String(describing: row.obstacle))"
                )
            }
        }
    }

    func testTheReasonOfAFailedEndSpeaksOfEndingTheSharing() throws {
        let cases: [(direction: ProjectTransferDirection?, block: ProjectSharingBlock, key: String)] = [
            (nil, .eventsNotSaved, "sharing.blocked.eventsNotSaved"),
            (.share, .eventsNotSaved, "sharing.blocked.eventsNotSaved"),
            (.return, .eventsNotSaved, "sharing.blocked.eventsNotSaved.end"),
            (.return, .calendarSignIn, "sharing.blocked.calendarSignIn")
        ]
        for language in ["en", "cs"] {
            let texts = try bundle(language)
            for row in cases {
                let value = texts.localizedString(forKey: row.key, value: "MISSING", table: nil)
                XCTAssertNotEqual(value, "MISSING", "\(language) \(row.key)")
                XCTAssertEqual(row.block.message(after: row.direction, bundle: texts), value, "\(language) \(row.key)")
            }
        }
    }

    func testOnlyAnObstacleOfEventsHasAReason() {
        XCTAssertEqual(ProjectTransferObstacle.eventsNotSaved.block, .eventsNotSaved)
        XCTAssertEqual(ProjectTransferObstacle.calendarSignIn.block, .calendarSignIn)
        XCTAssertNil(ProjectTransferObstacle.storageFull.block)
    }

    func testARowNamesTheEventItsDayAndTheAccount() throws {
        let english = try bundle("en")
        XCTAssertEqual(SharingBlockedEvents.name(event, bundle: english), "Fence")
        XCTAssertEqual(SharingBlockedEvents.name(BlockingEvent(id: "e2"), bundle: english), "Untitled event")
        XCTAssertEqual(SharingBlockedEvents.details(event).count, 2)
        XCTAssertEqual(SharingBlockedEvents.details(event).last, "jana@example.com")
        XCTAssertEqual(SharingBlockedEvents.details(BlockingEvent(id: "e2")), [])
        XCTAssertEqual(SharingBlockedEvents.day("soon"), "soon")
        XCTAssertNotEqual(SharingBlockedEvents.day("2027-02-03"), "2027-02-03")
    }

    func testATappedEventOpensInTheTenantThatHoldsIt() {
        let cases: [(phase: ProjectSharingPhase, spaceId: String?)] = [
            (.preview, nil),
            (.none, nil),
            (.shared, "s1")
        ]
        for row in cases {
            let router = SharingRouterSpy()
            let viewModel = SharingViewModel(
                model: ScriptedProjectSharingScreenModel(
                    state: ProjectSharingState(phase: row.phase, spaceId: "s1")
                ),
                router: router
            )

            viewModel.open(event)

            XCTAssertEqual(router.events, [["e1", row.spaceId]], "\(row.phase)")
        }
    }

    func testTheTypedInvitationComesBackAfterATappedEvent() {
        let router = SharingRouterSpy()
        let makeSheet = {
            SharingViewModel(model: ScriptedProjectSharingScreenModel(state: ProjectSharingState()), router: router)
        }
        let sheet = makeSheet()
        sheet.email = "petr@example.test"
        sheet.role = .viewer

        sheet.open(event)
        let reopened = makeSheet()

        XCTAssertEqual(reopened.email, "petr@example.test")
        XCTAssertEqual(reopened.role, .viewer)
        XCTAssertEqual(makeSheet().email, "", "the draft is used once")
    }

    func testNoNewTryIsOfferedWhileEventsStandInTheWay() {
        for inTheWay in [true, false] {
            let viewModel = SharingViewModel(
                model: ScriptedProjectSharingScreenModel(
                    state: ProjectSharingState(phase: .shared, hasEventsInTheWay: inTheWay)
                ),
                router: SharingRouterSpy()
            )
            XCTAssertEqual(viewModel.offersNewTry, !inTheWay)
        }
    }
}
