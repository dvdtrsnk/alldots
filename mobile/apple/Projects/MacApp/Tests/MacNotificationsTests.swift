@testable import AlldotsMac
import CoreKit
import MacKit
import XCTest

@MainActor
final class MacNotificationsTests: XCTestCase {

    private let defaults = UserDefaults(suiteName: "MacNotificationsTests") ?? .standard
    private let service = ServiceDouble()
    private let center = CenterDouble()
    private lazy var notifications = MacNotifications(
        service: service, preferences: service, center: center, defaults: defaults,
        changeDelay: .milliseconds(100), now: { Date(timeIntervalSince1970: 1_000) }
    )

    override func setUp() async throws {
        defaults.removePersistentDomain(forName: "MacNotificationsTests")
    }

    func testAPlanAddsWhatIsNewRemovesWhatIsStaleAndKeepsTheRest() async throws {
        notifications.signedIn(as: Self.user("a@b.cz"))
        service.planned = [Self.reminder("one", at: 2_000), Self.reminder("two", at: 3_000)]
        notifications.reconcile()
        try await eventually { self.center.held.count == 2 }
        service.planned = [Self.reminder("two", at: 3_000), Self.reminder("three", at: 4_000)]
        notifications.reconcile()
        try await eventually { Set(self.center.held.keys) == ["reminder.two", "reminder.three"] }
        XCTAssertEqual(center.scheduled, ["reminder.one", "reminder.two", "reminder.three"])
        XCTAssertEqual(center.badge, 7)
    }

    func testAPlanThatCannotBeReadKeepsTheRemindersTheMacHolds() async throws {
        notifications.signedIn(as: Self.user("a@b.cz"))
        service.planned = [Self.reminder("one", at: 2_000)]
        notifications.reconcile()
        try await eventually { self.center.held.count == 1 }
        service.planned = nil
        let reads = service.reads
        notifications.reconcile()
        try await eventually { self.service.reads > reads }
        XCTAssertEqual(Set(center.held.keys), ["reminder.one"])
    }

    func testSigningOutRemovesEverythingAndNothingIsPlannedUntilSomeoneSignsIn() async throws {
        notifications.signedIn(as: Self.user("a@b.cz"))
        service.planned = [Self.reminder("one", at: 2_000)]
        notifications.reconcile()
        try await eventually { self.center.held.count == 1 }
        await notifications.signedOut()
        XCTAssertEqual(center.held, [:])
        XCTAssertEqual(center.badge, 0)
        XCTAssertEqual(service.forgotten, 1)
        let reads = service.reads
        notifications.reconcile()
        try await Task.sleep(for: .milliseconds(50))
        XCTAssertEqual(service.reads, reads)
    }

    func testTheAppRemovesTheShownNotificationsOfASpaceThePersonLoses() async throws {
        let lost = ScriptedLostSpaces()
        let models = ScriptedScreenModelFactory()
        models.lostSpaces = { lost }
        let defaults = try XCTUnwrap(UserDefaults(suiteName: "MacLostSpaceNotificationsTests"))
        defer { defaults.removePersistentDomain(forName: "MacLostSpaceNotificationsTests") }
        let service = ServiceDouble()
        let center = CenterDouble()
        center.shown = [
            LocalNotification(
                identifier: "lost", title: "Plan", body: "", userInfo: ["space_id": "s1"], date: .distantPast
            ),
            LocalNotification(identifier: "own", title: "Plan", body: "", userInfo: [:], date: .distantPast)
        ]
        let composition = MacAppComposition(
            models: models,
            notifications: MacNotifications(
                service: service, preferences: service, center: center, defaults: defaults
            ),
            defaults: defaults,
            openWork: MacOpenWork()
        )
        composition.start()

        lost.send("s1")

        for _ in 0..<500 where center.removed.isEmpty { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertEqual(center.removed, ["lost"])
    }

    func testALostSpaceRemovesItsShownNotificationsOnly() async {
        center.shown = [
            LocalNotification(identifier: "lost", title: "", body: "", userInfo: ["space_id": "s1"], date: .now),
            LocalNotification(identifier: "other", title: "", body: "", userInfo: ["space_id": "s2"], date: .now),
            LocalNotification(identifier: "own", title: "", body: "", userInfo: [:], date: .now)
        ]

        await notifications.removeDelivered(ofSpace: "s1")

        XCTAssertEqual(center.removed, ["lost"])
    }

    func testAnotherPersonGetsTheRemindersOfTheOneBeforeRemoved() async throws {
        defaults.set("https://s.example|old@b.cz", forKey: "cz.alldots.notifications.owner")
        center.held = ["reminder.old": Self.notification("reminder.old")]
        service.planned = [Self.reminder("new", at: 2_000)]
        notifications.signedIn(as: Self.user("a@b.cz"))
        try await eventually { Set(self.center.held.keys) == ["reminder.new"] }
        XCTAssertEqual(service.forgotten, 1)
    }

    func testThePersonWhoComesWhileTheOneBeforeIsRemovedKeepsTheirReminders() async throws {
        notifications.signedIn(as: Self.user("a@b.cz"))
        service.planned = [Self.reminder("one", at: 2_000)]
        let leaving = Task { await notifications.signedOut() }
        await Task.yield()
        notifications.signedIn(as: Self.user("a@b.cz"))
        notifications.reconcile()
        await leaving.value
        try await eventually { Set(self.center.held.keys) == ["reminder.one"] }
        XCTAssertEqual(defaults.string(forKey: "cz.alldots.notifications.owner"), "https://s.example|a@b.cz")
    }

    // MARK: - Changes
    func testARunOfChangesOfTheKeptDataPlansOnce() async throws {
        notifications.start()
        notifications.signedIn(as: Self.user("a@b.cz"))
        service.planned = [Self.reminder("one", at: 2_000)]
        for _ in 0..<3 { service.data.continuation.yield() }
        try await eventually { Set(self.center.held.keys) == ["reminder.one"] }
        try await Task.sleep(for: .milliseconds(250))
        XCTAssertEqual(service.reads, 1)
    }

    func testARunOfChangedPreferencesIsWrittenOnceAndOnlyWhileSomeoneIsSignedIn() async throws {
        notifications.start()
        notifications.signedIn(as: Self.user("a@b.cz"))
        for _ in 0..<3 { service.changedPreferences.continuation.yield() }
        try await eventually { self.service.syncs == 1 }
        try await Task.sleep(for: .milliseconds(250))
        XCTAssertEqual(service.syncs, 1)
        await notifications.signedOut()
        service.changedPreferences.continuation.yield()
        try await Task.sleep(for: .milliseconds(250))
        XCTAssertEqual(service.syncs, 1)
    }

    // MARK: - Several people
    func testNothingIsPlannedOnceTheLastOfSeveralPeopleSignedOut() async throws {
        service.planned = [Self.reminder("one", at: 2_000)]
        for person in ["a@b.cz", "b@b.cz", "c@b.cz"] { notifications.signedIn(as: Self.user(person)) }
        await notifications.signedOut()
        let reads = service.reads
        try await Task.sleep(for: .milliseconds(50))
        XCTAssertEqual(center.held, [:])
        XCTAssertEqual(service.reads, reads)
        XCTAssertNil(defaults.string(forKey: "cz.alldots.notifications.owner"))
    }
}

// MARK: - Values
private extension MacNotificationsTests {

    static func user(_ email: String) -> SessionUser {
        SessionUser(email: email, role: "member", serverUrl: "https://s.example")
    }

    static func reminder(_ id: String, at seconds: TimeInterval) -> DeviceReminder {
        DeviceReminder(
            identifier: id, kind: .event, itemId: id, title: id,
            fireAt: Date(timeIntervalSince1970: seconds), startsAt: Date(timeIntervalSince1970: seconds)
        )
    }

    static func notification(_ identifier: String) -> LocalNotification {
        LocalNotification(identifier: identifier, title: "", body: "", userInfo: [:], date: .distantFuture)
    }

    func eventually(_ holds: @MainActor () -> Bool) async throws {
        let deadline = ContinuousClock.now + .seconds(5)
        while !holds() {
            guard ContinuousClock.now < deadline else { return XCTFail("It did not happen in time") }
            try await Task.sleep(for: .milliseconds(5))
        }
    }
}
