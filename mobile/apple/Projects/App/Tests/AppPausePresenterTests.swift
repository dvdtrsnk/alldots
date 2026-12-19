import CoreKit
import Foundation
import XCTest

@testable import Alldots

/// The session of a pause between `ShowAppPauseIntent` and the scene that shows its strip: which scene claims it, how
/// each way it ends is recorded, and when the grace window opens, over a backend double, a clock and waits the test
/// releases by hand.
@MainActor
final class AppPausePresenterTests: XCTestCase {

    private let link = URL(string: "instagram://app")

    // MARK: - Beginning
    func testBeginningReadsTheSettingsRecordsThePauseOnTheLocalDayAndWaitsForAScene() async throws {
        let fixture = Fixture()
        await fixture.presenter.begin(appName: "Instagram", appKey: "key.instagram", opening: .init(link: link))

        XCTAssertEqual(fixture.backend.started.map(\.appName), ["Instagram"])
        XCTAssertEqual(fixture.backend.started.map(\.appKey), ["key.instagram"], "The pause is kept under the key")
        XCTAssertEqual(fixture.backend.started.map(\.day), [IsoDay.string(from: fixture.clock.now())])
        let session = try XCTUnwrap(fixture.presenter.session)
        XCTAssertEqual(session.duration, 15)
        XCTAssertTrue(session.allowSkip, "Skipping is allowed unless the person turned it off")
        XCTAssertEqual(session.landingPage, .calendar)
        XCTAssertEqual(session.pauseId, "pause-1")
        XCTAssertEqual(session.appKey, "key.instagram")
        XCTAssertEqual(session.opening, .links([try XCTUnwrap(link)]))
        XCTAssertNil(session.timer, "The countdown starts when a scene shows the strip")
        XCTAssertNil(fixture.presenter.scene)
    }

    func testTheSessionCarriesWhetherTheWayOnIsOpenDuringTheWait() async throws {
        for allowed in [true, false] {
            let fixture = Fixture()
            fixture.backend.settings = AppBlockingSettings(waitSeconds: 30, allowSkip: allowed)
            await fixture.presenter.begin(appName: "Instagram", appKey: "key.instagram", opening: .init(link: link))
            let session = try XCTUnwrap(fixture.presenter.session)
            XCTAssertEqual(session.allowSkip, allowed)
            XCTAssertEqual(session.duration, 30)
        }
    }

    func testAPauseThatCouldNotBeRecordedIsStillShownAndRecordsNothingWhenItEnds() async throws {
        let fixture = Fixture()
        fixture.backend.startAnswer = nil
        await fixture.presenter.begin(appName: "Instagram", appKey: "key.instagram", opening: .init(link: link))
        let session = try XCTUnwrap(fixture.presenter.session)
        XCTAssertNil(session.pauseId)

        fixture.presenter.claim(scene: UUID())
        fixture.presenter.stay()

        XCTAssertNil(fixture.presenter.session)
        try await Task.sleep(for: .milliseconds(50))
        XCTAssertTrue(fixture.backend.ended.isEmpty)
    }

    func testABeginningEndsTheRunningPauseAsOneThePersonStayedThrough() async throws {
        let fixture = Fixture()
        await fixture.presenter.begin(appName: "Instagram", appKey: "key.instagram", opening: .init(link: link))
        fixture.presenter.claim(scene: UUID())
        fixture.clock.advance(by: 4)

        fixture.backend.startAnswer = "pause-2"
        await fixture.presenter.begin(appName: "Reddit", appKey: "key.reddit", opening: .nextAction)

        try await eventually { fixture.backend.ended.count == 1 }
        XCTAssertEqual(fixture.backend.ended.first?.pauseId, "pause-1")
        XCTAssertEqual(fixture.backend.ended.first?.waitedSeconds, 4)
        XCTAssertEqual(fixture.backend.ended.first?.openedTarget, false)
        XCTAssertEqual(fixture.presenter.session?.appName, "Reddit")
        XCTAssertNil(fixture.presenter.scene, "The new pause waits for a scene of its own")
    }

    func testABeginningThatAnotherOvertookWhileItReadTheSettingsLeavesTheSessionToTheNewerOne() async throws {
        let fixture = Fixture()
        fixture.backend.holdsSettings = true
        let first = Task {
            await fixture.presenter.begin(appName: "Instagram", appKey: "key.instagram", opening: .nextAction)
        }
        try await eventually { fixture.backend.settingsReads == 1 }
        let second = Task {
            await fixture.presenter.begin(appName: "Reddit", appKey: "key.reddit", opening: .nextAction)
        }
        try await eventually { fixture.backend.settingsReads == 2 }

        fixture.backend.releaseSettings(0)
        await first.value
        XCTAssertNil(fixture.presenter.session, "The overtaken beginning sets nothing")
        XCTAssertTrue(fixture.backend.started.isEmpty, "It records no pause the person never saw")

        fixture.backend.releaseSettings(1)
        await second.value
        XCTAssertEqual(fixture.presenter.session?.appName, "Reddit")
        XCTAssertEqual(fixture.backend.started.map(\.appName), ["Reddit"])
        XCTAssertTrue(fixture.backend.ended.isEmpty, "Nothing ends a pause that was not recorded")
    }

    // MARK: - Claiming
    func testExactlyOneSceneClaimsASessionAndLearnsTheLandingPage() async throws {
        let fixture = Fixture()
        let first = UUID()
        let second = UUID()
        XCTAssertNil(fixture.presenter.claim(scene: first), "Nothing to show before a session")

        await fixture.presenter.begin(appName: "Instagram", appKey: "key.instagram", opening: .init(link: link))
        XCTAssertEqual(fixture.presenter.claim(scene: first), .calendar)
        XCTAssertNil(fixture.presenter.claim(scene: second), "A second scene must not show the strip as well")
        XCTAssertNil(fixture.presenter.claim(scene: first), "The scene that claimed is not told twice")
        XCTAssertEqual(fixture.presenter.scene, first)
        let timer = try XCTUnwrap(fixture.presenter.session?.timer)
        XCTAssertEqual(timer, PauseTimer(startedAt: fixture.clock.now(), duration: 15))
        XCTAssertEqual(fixture.presenter.phase, .counting)
    }

    func testASessionNoSceneClaimsEndsAsOneThePersonStayedThrough() async throws {
        let fixture = Fixture()
        await fixture.presenter.begin(appName: "Instagram", appKey: "key.instagram", opening: .init(link: link))
        try await eventually { fixture.sleeper.requested.count == 1 }
        XCTAssertEqual(fixture.sleeper.requested, [.seconds(30)])

        fixture.sleeper.release(0)

        try await eventually { fixture.backend.ended.count == 1 }
        XCTAssertNil(fixture.presenter.session)
        XCTAssertEqual(fixture.backend.ended.first?.waitedSeconds, 0)
        XCTAssertEqual(fixture.backend.ended.first?.openedTarget, false)
    }

    // MARK: - Countdown
    func testTheWaitEndsIntoReadyAndThenFadesAwayAsResistedAfterAMinuteOfIdle() async throws {
        let fixture = Fixture()
        await fixture.presenter.begin(appName: "Instagram", appKey: "key.instagram", opening: .init(link: link))
        fixture.presenter.claim(scene: UUID())
        try await eventually { fixture.sleeper.requested.count == 2 }
        XCTAssertEqual(fixture.sleeper.requested, [.seconds(30), .seconds(15)])

        fixture.clock.advance(by: 15)
        fixture.sleeper.release(1)
        try await eventually { fixture.presenter.phase == .ready }
        XCTAssertNotNil(fixture.presenter.session, "The strip stays for the person to go on")
        try await eventually { fixture.sleeper.requested.count == 3 }
        XCTAssertEqual(fixture.sleeper.requested.last, .seconds(60))

        fixture.clock.advance(by: 60)
        fixture.sleeper.release(2)
        try await eventually { fixture.backend.ended.count == 1 }
        XCTAssertNil(fixture.presenter.session)
        XCTAssertNil(fixture.presenter.scene)
        XCTAssertEqual(fixture.backend.ended.first?.waitedSeconds, 75)
        XCTAssertEqual(fixture.backend.ended.first?.openedTarget, false)
        XCTAssertFalse(fixture.grace.isOpen(for: "Instagram"), "Staying lets nothing through")
    }

    // MARK: - Going on
    func testGoingOnBeforeTheWaitIsOverRecordsTheSecondsWaitedOpensTheGraceAndAnswersTheLink() async throws {
        let fixture = Fixture()
        await fixture.presenter.begin(appName: "Instagram", appKey: "key.instagram", opening: .init(link: link))
        fixture.presenter.claim(scene: UUID())
        fixture.clock.advance(by: 5.6)
        let outcome = Task { await fixture.presenter.end() }
        try await eventually { fixture.presenter.session != nil }
        await Task.yield()

        let opened = fixture.presenter.open()

        XCTAssertEqual(opened, link.map { [$0] })
        XCTAssertTrue(fixture.grace.isOpen(for: "Instagram"), "The window is open before the caller opens the app")
        XCTAssertNil(fixture.presenter.session)
        let ended = await outcome.value
        XCTAssertEqual(ended, .opened)
        try await eventually { fixture.backend.ended.count == 1 }
        XCTAssertEqual(fixture.backend.ended.first?.pauseId, "pause-1")
        XCTAssertEqual(fixture.backend.ended.first?.waitedSeconds, 5)
        XCTAssertEqual(fixture.backend.ended.first?.openedTarget, true)
    }

    func testGoingOnAnswersEveryLinkInTheOrderTheyWereGiven() async throws {
        let fixture = Fixture()
        let links = try [XCTUnwrap(URL(string: "instagram://")), XCTUnwrap(URL(string: "https://www.instagram.com/"))]
        await fixture.presenter.begin(appName: "Instagram", appKey: "key.instagram", opening: .links(links))
        fixture.presenter.claim(scene: UUID())

        XCTAssertEqual(fixture.presenter.open(), links)
    }

    func testAnAppWithNothingToOpenIsAnsweredNoLinkYetRecordedAsOpened() async throws {
        let fixture = Fixture()
        await fixture.presenter.begin(appName: "Wallet", appKey: "key.wallet", opening: .init(links: []))
        XCTAssertEqual(fixture.presenter.session?.opening, .nothing)
        fixture.presenter.claim(scene: UUID())

        XCTAssertEqual(fixture.presenter.open(), [])
        XCTAssertTrue(fixture.grace.isOpen(for: "Wallet"))
    }

    func testGoingOnWithoutALinkRecordsTheOpeningAndLeavesTheOpeningToTheShortcut() async throws {
        let fixture = Fixture()
        await fixture.presenter.begin(appName: "Instagram", appKey: "key.instagram", opening: .nextAction)
        fixture.presenter.claim(scene: UUID())
        fixture.clock.advance(by: 15)

        XCTAssertEqual(fixture.presenter.open(), [])

        XCTAssertTrue(
            fixture.grace.isOpen(for: "Instagram"),
            "The Shortcut's next action opens the app, which starts the automation"
        )
        try await eventually { fixture.backend.ended.count == 1 }
        XCTAssertEqual(fixture.backend.ended.first?.openedTarget, true)
        XCTAssertEqual(fixture.backend.ended.first?.waitedSeconds, 15)
    }

    func testStayingRecordsAResistedPauseAndTheSessionEndsOnce() async throws {
        let fixture = Fixture()
        await fixture.presenter.begin(appName: "Instagram", appKey: "key.instagram", opening: .init(link: link))
        fixture.presenter.claim(scene: UUID())
        fixture.clock.advance(by: 8)
        let outcome = Task { await fixture.presenter.end() }
        try await eventually { fixture.presenter.session != nil }
        await Task.yield()

        fixture.presenter.stay()
        fixture.presenter.stay()
        XCTAssertEqual(fixture.presenter.open(), [], "An ended session cannot be opened")

        let ended = await outcome.value
        XCTAssertEqual(ended, .stayed)
        try await eventually { fixture.backend.ended.count == 1 }
        try await Task.sleep(for: .milliseconds(50))
        XCTAssertEqual(fixture.backend.ended.count, 1, "One pause is recorded once")
        XCTAssertEqual(fixture.backend.ended.first?.waitedSeconds, 8)
        XCTAssertEqual(fixture.backend.ended.first?.openedTarget, false)
        XCTAssertFalse(fixture.grace.isOpen(for: "Instagram"))
    }

    func testAStayThatNamesAnEarlierSessionLeavesTheRunningOneAlone() async throws {
        let fixture = Fixture()
        await fixture.presenter.begin(appName: "Instagram", appKey: "key.instagram", opening: .init(link: link))
        let earlier = try XCTUnwrap(fixture.presenter.session?.id)
        fixture.backend.startAnswer = "pause-2"
        await fixture.presenter.begin(appName: "Reddit", appKey: "key.reddit", opening: .nextAction)

        fixture.presenter.stay(sessionId: earlier)

        XCTAssertEqual(fixture.presenter.session?.appName, "Reddit")
        let running = try XCTUnwrap(fixture.presenter.session?.id)
        fixture.presenter.stay(sessionId: running)
        XCTAssertNil(fixture.presenter.session)
    }

    func testACancelledEndAnswersAtOnceThatThePersonStayedAndLeavesTheSessionRunning() async throws {
        let fixture = Fixture()
        await fixture.presenter.begin(appName: "Instagram", appKey: "key.instagram", opening: .init(link: link))
        let outcome = Task { await fixture.presenter.end() }
        try await eventually { fixture.presenter.session != nil }
        await Task.yield()

        outcome.cancel()

        let answer = await outcome.value
        XCTAssertEqual(answer, .stayed)
        XCTAssertNotNil(fixture.presenter.session, "The strip stays for the person to go on")
    }

    func testWithNoSessionTheEndAnswersAtOnceThatThePersonStayed() async {
        let fixture = Fixture()
        let outcome = await fixture.presenter.end()
        XCTAssertEqual(outcome, .stayed)
    }

    // MARK: - Helpers
    @MainActor
    private final class Fixture {

        let backend = PauseBackendDouble()
        let clock = ManualClock()
        let sleeper = ManualSleeper()
        let grace: PauseGrace
        let presenter: AppPausePresenter

        init() {
            grace = PauseGrace(window: 8, now: clock.now)
            presenter = AppPausePresenter(
                backend: backend,
                grace: grace,
                now: clock.now,
                sleep: sleeper.sleep,
                keepRunning: { _ in }
            )
        }
    }
}
