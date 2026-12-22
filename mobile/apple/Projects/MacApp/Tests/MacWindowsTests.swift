@testable import AlldotsMac
import CoreKit
import MacKit
@testable import MacShell
import XCTest

@MainActor
final class MacWindowsTests: XCTestCase {

    func testADraftInAQuickCreatePanelKeepsTheWindowAndTheAppUntilThePersonLetsItGo() async throws {
        let user = SessionUser(email: "a@b.cz", role: "owner", serverUrl: "https://alldots.example.cz")
        let models = ScriptedScreenModelFactory()
        models.session = { ScriptedSessionScreenModel(state: .signedIn(user)) }
        let defaults = try XCTUnwrap(UserDefaults(suiteName: "MacWindowsTests"))
        defer { defaults.removePersistentDomain(forName: "MacWindowsTests") }
        let service = ServiceDouble()
        let work = MacOpenWork()
        let composition = MacAppComposition(
            models: models,
            notifications: MacNotifications(
                service: service, preferences: service, center: CenterDouble(), defaults: defaults
            ),
            defaults: defaults,
            openWork: work
        )
        let windows = MacWindows(composition: composition, defaults: defaults)
        composition.start()
        windows.open()
        try await eventually { windows.active != nil }
        let model = try XCTUnwrap(windows.active)
        let window = try XCTUnwrap(NSApp.windows.first { $0.delegate === windows })
        XCTAssertFalse(work.hasWork)
        XCTAssertTrue(windows.windowShouldClose(window))

        model.create(.task())
        model.creating?.holdsDraft(true)
        XCTAssertTrue(work.hasWork)
        let staying = Task { await work.finish() }
        try await eventually { model.isDiscarding }
        model.keepDraft()
        let ends = await staying.value
        XCTAssertFalse(ends)

        XCTAssertFalse(windows.windowShouldClose(window))
        model.discardDraft()
        try await eventually { !window.isVisible }
        XCTAssertFalse(work.hasWork)
    }

    private func eventually(_ condition: () -> Bool) async throws {
        for _ in 0..<500 where !condition() { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertTrue(condition())
    }
}
