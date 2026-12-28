import AppKit
import CoreKit
@testable import MacCalendar
import SwiftUI
import XCTest

/// The searches of an event over a store that answers a letter after the next one is typed.
@MainActor
final class CalendarSearchTests: XCTestCase {

    // MARK: - Properties
    private var window: NSWindow!

    override func tearDown() async throws {
        window?.contentView = nil
        window?.close()
        window = nil
    }

    // MARK: - Tests
    func testFastTypingKeepsEveryLetterOfASearchForPeople() async throws {
        let (model, inviting) = inviting(InviteePickerState())
        await show(CalendarInviteePicker(store: inviting.store))
        try press("p", code: 35)
        try press("l", code: 37)
        await until { model.actions.last == .search("pl") }
        XCTAssertEqual(model.actions.last, .search("pl"))
        for answer in ["p", "pl"] {
            model.publish(InviteePickerState(query: answer, phase: .searching))
            await until { inviting.store.state.query == answer }
            try await Task.sleep(for: .milliseconds(50))
            XCTAssertEqual(typed, "pl", "after \(answer)")
        }
        XCTAssertEqual(model.actions.last, .search("pl"))
    }

    func testReturnPicksAPersonOnlyOnceTheSearchHasAnswered() async throws {
        let (model, inviting) = inviting(InviteePickerState())
        await show(CalendarInviteePicker(store: inviting.store))
        try press("e", code: 14)
        await until { model.actions == [.search("e")] }
        let rows = [InviteeRow(kind: .personAddress, name: "Eva", address: "eva@example.test")]
        // The rows of a text before are still there while the next one is searched.
        for phase in [InviteeSearchPhase.searching, .ready] {
            model.publish(InviteePickerState(query: "e", phase: phase, rows: rows))
            await until { inviting.store.state.phase == phase }
            try await Task.sleep(for: .milliseconds(50))
            try press("\r", code: 36)
            XCTAssertEqual(model.actions.count, phase == .ready ? 2 : 1)
        }
        XCTAssertEqual(model.actions.last, .toggle(address: "eva@example.test"))
    }

    func testAChoiceOfPeopleThatIsOpenedAgainShowsItsSearch() async {
        let (model, inviting) = inviting(InviteePickerState(query: "eva", phase: .ready))
        await show(CalendarInviteePicker(store: inviting.store))
        XCTAssertEqual(typed, "eva")
        XCTAssertEqual(model.actions, [])
    }

    func testFastTypingKeepsEveryLetterOfASearchForAProjectAndReturnWaitsForItsAnswer() async throws {
        let details = Details()
        await show(ProjectPage(details: details))
        try press("p", code: 35)
        try press("l", code: 37)
        await until { details.searches.last == "pl" }
        XCTAssertEqual(details.searches.last, "pl")
        details.answer("p", projects: ["Paris", "Plan"])
        try await Task.sleep(for: .milliseconds(50))
        XCTAssertEqual(typed, "pl")
        try press("\r", code: 36)
        XCTAssertEqual(details.picked, [])
        details.answer("pl", projects: ["Plan"])
        try await Task.sleep(for: .milliseconds(50))
        XCTAssertEqual(typed, "pl")
        try press("\r", code: 36)
        XCTAssertEqual(details.picked, [.selectProject("Plan")])

        details.isShown = false
        await until { details.searches.last == "" }
        XCTAssertEqual(details.searches.last, "")
    }

    private func inviting(_ state: InviteePickerState) -> (ScriptedInviteePickerScreenModel, CalendarInviting) {
        let model = ScriptedInviteePickerScreenModel(state: state)
        return (model, CalendarInviting(model: model) { _, _ in })
    }

    // MARK: - Helpers
    private func show(_ view: some View) async {
        window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 340, height: 420), styleMask: [.titled], backing: .buffered,
            defer: false
        )
        window.isReleasedWhenClosed = false
        window.contentView = NSHostingView(rootView: view)
        window.makeKeyAndOrderFront(nil)
        await until { self.window.firstResponder is NSTextView }
    }

    private var typed: String? { (window.firstResponder as? NSTextView)?.string }

    private func press(_ characters: String, code: UInt16) throws {
        window.sendEvent(try XCTUnwrap(NSEvent.keyEvent(
            with: .keyDown, location: .zero, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime,
            windowNumber: window.windowNumber, context: nil, characters: characters,
            charactersIgnoringModifiers: characters, isARepeat: false, keyCode: code
        )))
    }

    private func until(_ condition: () -> Bool) async {
        for _ in 0..<300 where !condition() { try? await Task.sleep(for: .milliseconds(10)) }
    }
}

/// What the store of the details tells, when the test says so.
@MainActor
private final class Details: ObservableObject {

    @Published var state = ItemDetailsState(choices: .ready)
    @Published var isShown = true
    var sent: [ItemDetailsAction] = []

    var searches: [String] {
        sent.compactMap { if case .searchProjects(let text) = $0 { text } else { nil } }
    }

    var picked: [ItemDetailsAction] {
        sent.filter { if case .selectProject = $0 { true } else { false } }
    }

    func answer(_ search: String, projects: [String] = []) {
        state = ItemDetailsState(
            choices: .ready,
            projectChoices: projects.map { ProjectRef(id: $0, title: $0) },
            projectSearch: search
        )
    }
}

private struct ProjectPage: View {

    @ObservedObject var details: Details

    var body: some View {
        if details.isShown {
            CalendarProjectPicker(state: details.state, send: { details.sent.append($0) }, done: {})
        }
    }
}
