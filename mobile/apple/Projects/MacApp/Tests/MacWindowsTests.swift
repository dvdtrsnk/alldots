@testable import AlldotsMac
import CoreKit
import MacKit
import MacRecordings
@testable import MacShell
import XCTest

@MainActor
final class MacWindowsTests: XCTestCase {

    private let session = ScriptedSessionScreenModel(state: .signedIn(
        SessionUser(email: "a@b.cz", role: "owner", serverUrl: "https://alldots.example.cz")
    ))
    private let work = MacOpenWork()
    private let undoModel = ScriptedUndoModel()
    private let lost = ScriptedLostSpaces()
    private var composition: MacAppComposition?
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

    func testTheWindowsComeBackAfterARelaunchAndGoWithThePerson() async throws {
        let (first, _) = try await open()
        first.active?.open(.habits)
        first.open(MacWindowModel(shell: nil, destination: .trash))
        first.terminate()
        NSApp.windows.filter { $0.delegate === first }.forEach { $0.close() }
        XCTAssertEqual(storedPages, [[.start, .habits], [.trash]])

        let session = ScriptedSessionScreenModel(state: session.state)
        let composition = composition(session)
        let second = MacWindows(composition: composition, defaults: defaults)
        composition.start()
        try await eventually { composition.shell != nil }
        second.openStored()
        XCTAssertEqual(NSApp.windows.filter { $0.delegate === second }.count, 2)
        defaults.removeObject(forKey: Self.key)
        second.terminate()
        XCTAssertEqual(storedPages, [[.start, .habits], [.trash]])
        session.publish(.signedOut)
        try await eventually { self.defaults.data(forKey: Self.key) == nil }
        NSApp.windows.filter { $0.delegate === second }.forEach { $0.close() }
    }

    func testAnotherRoleOfTheSamePersonKeepsTheirTabsAndAnotherPersonDoesNot() async throws {
        let (windows, window) = try await open()
        let model = try XCTUnwrap(windows.active)
        session.publish(.signedIn(member("A@b.cz")))
        try await Task.sleep(for: .milliseconds(50))
        XCTAssertTrue(windows.active === model)
        session.publish(.signedIn(member("b@b.cz")))
        try await eventually { windows.active.map { $0 !== model } ?? false }
        window.close()
    }

    func testANotificationOpensWhatItIsAboutInTheFrontWindow() async throws {
        let (windows, window) = try await open()
        let model = try XCTUnwrap(windows.active)
        let notifications = try XCTUnwrap(composition).notifications
        for (target, id) in [
            (NotificationTarget.event(id: "e", spaceId: nil), MacDestination.item(kind: .event, id: "e")),
            (.task(id: "t", spaceId: nil), .item(kind: .task, id: "t"))
        ] {
            notifications.openTarget(target)
            XCTAssertEqual(model.activeTab.peek?.current.destination, id)
        }
        notifications.openTarget(.invitations)
        XCTAssertEqual(model.current.destination, .invitations)
        window.close()
    }

    func testANotificationOfAnEventOrATaskOpensItAsideInItsTenantAndAnApprovalThePageOfRequests() async throws {
        let (windows, window) = try await open()
        let model = try XCTUnwrap(windows.active)
        let notifications = try XCTUnwrap(composition).notifications
        for (target, destination) in [
            (NotificationTarget.event(id: "e", spaceId: "s1"),
             MacDestination.item(kind: .event, id: "e", spaceId: "s1")),
            (.event(id: "e", spaceId: nil), .item(kind: .event, id: "e")),
            (.task(id: "t", spaceId: "s1"), .item(kind: .task, id: "t", spaceId: "s1")),
            (.task(id: "t", spaceId: nil), .item(kind: .task, id: "t"))
        ] {
            notifications.openTarget(target)
            XCTAssertEqual(model.activeTab.peek?.current.destination, destination)
        }
        notifications.openTarget(.approval(id: "a", spaceId: "s1"))
        XCTAssertEqual(model.current.destination, .semp(.approvals))
        window.close()
    }

    func testANotificationAboutASharedProjectOpensItsPageOrTheProjects() async throws {
        let (windows, window) = try await open()
        let model = try XCTUnwrap(windows.active)
        let notifications = try XCTUnwrap(composition).notifications
        notifications.openTarget(.project(id: "p", spaceId: "s1"))
        XCTAssertNil(model.sharing)
        XCTAssertEqual(model.current.destination, .project(id: "p", spaceId: "s1"))
        XCTAssertEqual(model.snapshot.tabs.first?.pages.last?.destination, .project(id: "p", spaceId: "s1"))
        notifications.openTarget(.projects)
        XCTAssertEqual(model.current.destination, .allProjects)
        window.close()
    }

    func testANotificationAboutAMoveThatFailedOpensThePageOfTheItemInItsTenant() async throws {
        let (windows, window) = try await open()
        let model = try XCTUnwrap(windows.active)
        let notifications = try XCTUnwrap(composition).notifications
        for (target, destination) in [
            (NotificationTarget.item(id: "p", databaseKey: "projects", spaceId: "s1"),
             MacDestination.project(id: "p", spaceId: "s1")),
            (.item(id: "n", databaseKey: "pages"), .collectionItem(id: "n", databaseKey: "pages")),
            (.item(id: "e", databaseKey: "events", spaceId: "s1"), .item(kind: .event, id: "e", spaceId: "s1"))
        ] {
            notifications.openTarget(target)
            XCTAssertEqual(model.current.destination, destination)
        }
        window.close()
    }

    func testANotificationAboutAnItemThatStartsTheAppOpensItsPageOnceThePersonIsThere() async throws {
        let composition = composition(session)
        let windows = MacWindows(composition: composition, defaults: defaults)
        windows.open()
        composition.notifications.openTarget(.item(id: "n", databaseKey: "pages", spaceId: "s1"))
        composition.start()
        let page = MacDestination.collectionItem(id: "n", databaseKey: "pages", spaceId: "s1")
        try await eventually { windows.active?.current.destination == page }
        NSApp.windows.filter { $0.delegate === windows }.forEach { $0.close() }
    }

    func testANotificationAboutInvitationsOpensTheirPageOfTheSettings() async throws {
        let (windows, window) = try await open()
        try XCTUnwrap(composition).notifications.openTarget(.projectInvitations)
        try await eventually { isShowingSettings(windows) }
        NSApp.windows.filter { $0.delegate === windows }.forEach { $0.close() }
        window.close()
    }

    func testANotificationAboutInvitationsThatStartsTheAppOpensTheirPageOnceThePersonIsThere() async throws {
        let composition = composition(session)
        let windows = MacWindows(composition: composition, defaults: defaults)
        windows.open()
        composition.notifications.openTarget(.projectInvitations)
        XCTAssertFalse(isShowingSettings(windows))
        composition.start()
        try await eventually { isShowingSettings(windows) }
        NSApp.windows.filter { $0.delegate === windows }.forEach { $0.close() }
    }

    func testANotificationAboutAProjectThatStartsTheAppOpensItsPageOnceThePersonIsThere() async throws {
        let composition = composition(session)
        let windows = MacWindows(composition: composition, defaults: defaults)
        windows.open()
        composition.notifications.openTarget(.project(id: "p", spaceId: "s1"))
        composition.start()
        try await eventually { windows.active?.current.destination == .project(id: "p", spaceId: "s1") }
        NSApp.windows.filter { $0.delegate === windows }.forEach { $0.close() }
    }

    private func isShowingSettings(_ windows: MacWindows) -> Bool {
        let title = MacDestination.settings().kindTitle
        return NSApp.windows.contains { $0.delegate === windows && $0.title == title && $0.isVisible }
    }

    func testTheFloatingRecordingOpensItsPageInTheFrontWindowOrInANewOne() async throws {
        let (windows, window) = try await open()
        MacRecordingsPages.openPage(.meeting(eventId: "e"))
        XCTAssertEqual(windows.active?.current.destination, .meeting(eventId: "e"))
        window.close()
        XCTAssertNil(windows.active)
        MacRecordingsPages.openPage(.recordings)
        XCTAssertEqual(windows.active?.current.destination, .recordings)
        NSApp.windows.filter { $0.delegate === windows }.forEach { $0.close() }
    }

    func testANotificationThatStartsTheAppOpensOnceThePersonIsThere() async throws {
        let composition = composition(session)
        let windows = MacWindows(composition: composition, defaults: defaults)
        windows.open()
        composition.notifications.openTarget(.invitations)
        XCTAssertNil(windows.active)
        composition.start()
        try await eventually { windows.active?.current.destination == .invitations }
        NSApp.windows.filter { $0.delegate === windows }.forEach { $0.close() }
    }

    func testAPasswordResetLinkThatStartsTheAppShowsItsFormInTheFrontWindowOnly() async throws {
        let first = composition(session)
        let windows = MacWindows(composition: first, defaults: defaults)
        XCTAssertFalse(first.openLink(try XCTUnwrap(URL(string: "https://alldots.app/?page=pricing"))))
        XCTAssertNil(first.passwordReset)
        XCTAssertTrue(first.openLink(try Self.reset("abc")))
        try await Task.sleep(for: .milliseconds(50))
        XCTAssertNotNil(first.passwordReset, "It waits for the windows")
        windows.openStored()
        XCTAssertEqual(tokens(in: windows), ["abc"])
        XCTAssertNil(first.passwordReset)
        windows.open()
        XCTAssertTrue(first.openLink(try Self.reset("def")))
        try await eventually { tokens(in: windows).contains("def") }
        XCTAssertEqual(windows.mains.count, 2)
        XCTAssertEqual(tokens(in: windows).filter { $0 == "def" }, ["def"])
        NSApp.windows.filter { $0.delegate === windows }.forEach { $0.close() }
    }

    func testAPasswordResetLinkOpensAWindowWhenThereIsNone() async throws {
        let (windows, window) = try await open()
        windows.openStored()
        NSApp.windows.filter { $0.delegate === windows }.forEach { $0.close() }
        XCTAssertFalse(window.isVisible)
        XCTAssertTrue(try XCTUnwrap(composition).openLink(try Self.reset("abc")))
        try await eventually { tokens(in: windows) == ["abc"] }
        NSApp.windows.filter { $0.delegate === windows }.forEach { $0.close() }
    }

    func testTheChangesOfOnePersonAreNotTakenBackInTheSessionOfAnother() async throws {
        let (windows, window) = try await open()
        let undo = try XCTUnwrap(composition).undo
        undoModel.record(.deleteTask)
        try await eventually { undo.manager.canUndo }
        session.publish(.signedIn(member("b@b.cz")))
        try await eventually { !undo.manager.canUndo }
        XCTAssertEqual(undoModel.clearCalls, 1)
        XCTAssertNotNil(windows.active)
        window.close()
    }

    func testSempAskedFromTheSettingsTakesTheObjectsAlong() async throws {
        let (windows, window) = try await open()
        let model = try XCTUnwrap(windows.active)
        MacSettingsNavigation(windows: windows).showSemp(.new, about: [SempTarget(kind: .task, title: "Call")])
        XCTAssertTrue(model.isSempOpen)
        XCTAssertEqual(model.sempObjects.take().map(\.title), ["Call"])
        window.close()
    }

    // MARK: - Helpers
    private static let key = "macWindows"

    /// The tokens of the forms the windows show.
    private func tokens(in windows: MacWindows) -> [String] {
        windows.mains.compactMap { $0.content.passwordReset?.token }
    }

    private static func reset(_ token: String) throws -> URL {
        try XCTUnwrap(URL(string: "https://alldots.app/?page=password-reset#token=" + token))
    }

    private func member(_ email: String) -> SessionUser {
        SessionUser(email: email, role: "member", serverUrl: "https://alldots.example.cz")
    }

    /// The pages of the stored windows, each with the history of its first tab.
    private var storedPages: [[MacDestination]] {
        MacWindowSnapshot.windows(from: defaults.data(forKey: Self.key) ?? Data())
            .map { $0.tabs[0].pages.map(\.destination) }
            .sorted { $0.count > $1.count }
    }

    /// A window of someone who is signed in.
    fileprivate func open() async throws -> (MacWindows, NSWindow) {
        let composition = composition(session)
        self.composition = composition
        let windows = MacWindows(composition: composition, defaults: defaults)
        composition.start()
        windows.open()
        try await eventually { windows.active != nil }
        return (windows, try XCTUnwrap(NSApp.windows.first { $0.delegate === windows }))
    }

    private func composition(_ session: ScriptedSessionScreenModel) -> MacAppComposition {
        let models = ScriptedScreenModelFactory()
        models.session = { session }
        models.undo = { [undoModel] in undoModel }
        models.lostSpaces = { [lost] in lost }
        let service = ServiceDouble()
        return MacAppComposition(
            models: models,
            notifications: MacNotifications(
                service: service, preferences: service, center: CenterDouble(), defaults: defaults
            ),
            defaults: defaults,
            openWork: work
        )
    }

    private func eventually(_ condition: () -> Bool) async throws {
        for _ in 0..<500 where !condition() { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertTrue(condition())
    }
}

// MARK: - Settings
extension MacWindowsTests {

    func testASharedProjectAskedForFromTheSettingsOpensInTheFrontWindow() async throws {
        let (windows, window) = try await open()
        let model = try XCTUnwrap(windows.active)
        let settings = MacSettingsNavigation(windows: windows)
        settings.openSharedProject(id: "p", spaceId: "s1", name: "Cottage")
        XCTAssertNil(model.sharing)
        XCTAssertEqual(model.current.destination, .project(id: "p", spaceId: "s1"))
        settings.showSharing(projectId: "q")
        XCTAssertEqual(model.sharing?.id, "q")
        window.close()
    }
}

// MARK: - Lost projects
extension MacWindowsTests {

    func testAProjectLostWithoutAWindowIsNotInTheOnesThatComeBack() async throws {
        let (windows, window) = try await open()
        let model = try XCTUnwrap(windows.active)
        model.open(.habits)
        model.newTab(.project(id: "p", spaceId: "s"))
        model.current.context.describe(title: "Cottage", icon: nil)
        window.close()
        XCTAssertTrue(storedText.contains("Cottage"))

        lost.send("s")
        try await eventually { !storedText.contains("Cottage") }
        windows.reopen()

        let back = try XCTUnwrap(windows.active)
        XCTAssertEqual(back.allEntries.map(\.destination), [.start, .habits])
        XCTAssertFalse(back.allEntries.contains { $0.context.title == "Cottage" })
        windows.terminate()
        XCTAssertFalse(storedText.contains("Cottage"))
        NSApp.windows.filter { $0.delegate === windows }.forEach { $0.close() }
    }

    func testAWindowOfWhichTheLossLeftNothingIsReplacedByANewOne() async throws {
        let (windows, window) = try await open()
        let model = try XCTUnwrap(windows.active)
        model.newTab(.project(id: "p", spaceId: "s"))
        model.closeOthers(model.activeTabId)
        window.close()

        lost.send("s")
        try await eventually { storedText.isEmpty }
        windows.reopen()

        XCTAssertEqual(windows.active?.allEntries.map(\.destination), [.start])
        NSApp.windows.filter { $0.delegate === windows }.forEach { $0.close() }
    }

    /// The stored windows as they lie in the defaults.
    private var storedText: String {
        defaults.data(forKey: Self.key).flatMap { String(data: $0, encoding: .utf8) } ?? ""
    }
}
