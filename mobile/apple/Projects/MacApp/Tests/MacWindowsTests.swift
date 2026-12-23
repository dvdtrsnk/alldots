@testable import AlldotsMac
import CoreKit
import MacKit
@testable import MacShell
import XCTest

@MainActor
final class MacWindowsTests: XCTestCase {

    private let session = ScriptedSessionScreenModel(state: .signedIn(
        SessionUser(email: "a@b.cz", role: "owner", serverUrl: "https://alldots.example.cz")
    ))
    private let work = MacOpenWork()
    private let defaults = UserDefaults(suiteName: "MacWindowsTests") ?? .standard

    override func tearDown() async throws { defaults.removePersistentDomain(forName: "MacWindowsTests") }

    func testAWindowIsCalledByItsPageAndByTheAppOnceThePersonSignedOut() async throws {
        let (windows, window) = try await open()
        let page = try XCTUnwrap(windows.active?.pageContext)
        try await eventually {
            // The page tells its own name once it is on screen, which may be after the first try.
            page.describe(title: "Private event", icon: nil)
            return window.title == "Private event"
        }
        session.publish(.signedOut)
        try await eventually { windows.active == nil }
        XCTAssertEqual(window.title, "Alldots")
        window.close()
    }

    func testADraftInAQuickCreatePanelKeepsTheWindowAndTheAppUntilThePersonLetsItGo() async throws {
        let (windows, window) = try await open()
        let model = try XCTUnwrap(windows.active)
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

    /// A window of someone who is signed in.
    private func open() async throws -> (MacWindows, NSWindow) {
        let models = ScriptedScreenModelFactory()
        models.session = { [session] in session }
        let service = ServiceDouble()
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
        return (windows, try XCTUnwrap(NSApp.windows.first { $0.delegate === windows }))
    }

    private func eventually(_ condition: () -> Bool) async throws {
        for _ in 0..<500 where !condition() { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertTrue(condition())
    }
}
