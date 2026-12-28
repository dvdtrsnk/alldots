@testable import AlldotsMac
import CoreKit
import MacKit
@testable import MacShell
import XCTest

@MainActor
final class MacSignOutTests: XCTestCase {

    func testSigningOutWaitsForTheWorkAndStopsWhenThePersonStays() async throws {
        let user = SessionUser(email: "a@b.cz", role: "owner", serverUrl: "https://alldots.example.cz")
        let session = ScriptedSessionScreenModel(state: .signedIn(user))
        let models = ScriptedScreenModelFactory()
        models.session = { session }
        let defaults = try XCTUnwrap(UserDefaults(suiteName: "MacSignOutTests"))
        defer { defaults.removePersistentDomain(forName: "MacSignOutTests") }
        let service = ServiceDouble()
        let work = MacOpenWork()
        let keeper = Keeper()
        work.register(keeper)
        let composition = MacAppComposition(
            models: models,
            notifications: MacNotifications(
                service: service, preferences: service, center: CenterDouble(), defaults: defaults
            ),
            defaults: defaults,
            openWork: work
        )
        composition.start()
        try await eventually { composition.shell != nil }
        let shell = try XCTUnwrap(composition.shell)

        shell.signOut()
        try await eventually { keeper.asked == 1 }
        XCTAssertEqual(session.actions, [])
        keeper.saves = true
        shell.signOut()
        try await eventually { session.actions == [.signOut] }

        session.publish(.signedOut)
        try await eventually { composition.shell == nil }
        XCTAssertEqual(keeper.ended, 1)
    }

    private func eventually(_ condition: () -> Bool) async throws {
        for _ in 0..<500 where !condition() { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertTrue(condition())
    }

    private final class Keeper: MacWorkKeeping {

        let hasWork = true
        var saves = false
        private(set) var asked = 0
        private(set) var ended = 0

        func finish() async -> Bool {
            asked += 1
            return saves
        }

        func sessionEnded() { ended += 1 }
    }
}
