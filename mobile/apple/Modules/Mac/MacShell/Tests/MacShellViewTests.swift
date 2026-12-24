import AppKit
import CoreKit
import MacKit
@testable import MacShell
import SwiftUI
import XCTest

/// The places of a window keep the views of their pages, whatever the window looks like meanwhile.
@MainActor
final class MacShellViewTests: XCTestCase {

    private static let suite = "MacShellViewTests"
    private let defaults = UserDefaults(suiteName: suite) ?? .standard
    private let window = NSWindow(
        contentRect: NSRect(x: 0, y: 0, width: 1500, height: 800),
        styleMask: [.titled, .fullSizeContentView],
        backing: .buffered, defer: false
    )

    override func setUp() async throws { defaults.removePersistentDomain(forName: Self.suite) }

    override func tearDown() async throws {
        window.contentView = nil
        window.close()
    }

    func testTheSempPanelKeepsItsDraftWhenTheWindowGetsNarrowAndWhenItIsClosed() async throws {
        let model = try await show()
        model.showSemp()
        let draft = try await field()
        draft.stringValue = "draft"
        window.setContentSize(NSSize(width: 920, height: 800))
        try await wait { model.showsOnePanel }
        model.toggleSemp()
        try await settle()
        model.toggleSemp()
        window.setContentSize(NSSize(width: 1500, height: 800))
        try await wait { !model.showsOnePanel }
        XCTAssertTrue(try XCTUnwrap(fields.first) === draft)
        XCTAssertEqual(fields.map(\.stringValue), ["draft"])
    }

    func testTheKeyboardLeavesTheSempPanelWithItAndComesBack() async throws {
        let model = try await show()
        model.showSemp()
        let draft = try await field()
        window.makeFirstResponder(draft)
        XCTAssertNotNil(draft.currentEditor())
        model.toggleSemp()
        try await wait { draft.currentEditor() == nil }
        XCTAssertTrue(window.firstResponder === window)
        XCTAssertTrue(draft.window === window)
        model.toggleSemp()
        try await wait { draft.currentEditor() != nil }
    }

    func testThePeekKeepsItsDraftBehindATabWithoutOneAndBehindTheSempPanel() async throws {
        let model = try await show()
        model.open(.item(kind: .task, id: "t"), .peek)
        let draft = try await field()
        draft.stringValue = "draft"
        model.newTab(.inbox)
        try await wait { draft.isHiddenOrHasHiddenAncestor }
        model.selectTab(number: 1)
        try await wait { !draft.isHiddenOrHasHiddenAncestor }
        XCTAssertTrue(draft.window === window)
        window.setContentSize(NSSize(width: 920, height: 800))
        try await wait { model.showsOnePanel }
        model.showSemp()
        try await wait { draft.isHiddenOrHasHiddenAncestor }
        model.toggleSemp()
        try await wait { !draft.isHiddenOrHasHiddenAncestor }
        XCTAssertEqual(draft.stringValue, "draft")
        XCTAssertTrue(draft.window === window)
    }

    func testEscapeInAQuickCreatePanelIsTheShellsAndAsksAboutTheDraft() async throws {
        let model = try await show()
        model.create(.project())
        try await settle()
        let probe = try XCTUnwrap(probe)
        model.creating?.holdsDraft(true)
        XCTAssertFalse(probe.takes(try key(0)))
        XCTAssertTrue(probe.takes(try key(53)))
        XCTAssertTrue(model.isDiscarding)
        model.keepDraft()
        XCTAssertNotNil(model.creating)
        model.creating?.holdsDraft(false)
        try await wait { window.attachedSheet == nil }
        XCTAssertTrue(probe.takes(try key(53)))
        XCTAssertNil(model.creating)
    }

    func testTheQuestionAboutADraftIsAnsweredByItsButtonsAndClosesWhenNothingAsksAnyLonger() async throws {
        let model = try await show()
        for isKept in [true, false] {
            model.create(.project())
            model.creating?.holdsDraft(true)
            model.endCreate()
            try await wait { window.attachedSheet != nil }
            let buttons = views(in: window.attachedSheet).compactMap { $0 as? NSButton }.filter { $0.action != nil }
            XCTAssertEqual(
                buttons.map(\.keyEquivalent).sorted(), ["", "\u{1b}"], "Escape keeps the draft and Return does nothing"
            )
            XCTAssertEqual(buttons.first { $0.keyEquivalent.isEmpty }?.hasDestructiveAction, true)
            try XCTUnwrap(buttons.first { $0.hasDestructiveAction != isKept }).performClick(nil)
            try await wait { !model.isDiscarding && window.attachedSheet == nil }
            XCTAssertEqual(model.creating != nil, isKept)
        }
        model.create(.project())
        let creation = try XCTUnwrap(model.creating)
        creation.holdsDraft(true)
        model.endCreate()
        try await wait { window.attachedSheet != nil }
        // The panel finished by itself, as when what it was saving is saved.
        model.endCreate(creation)
        try await wait { window.attachedSheet == nil }
        XCTAssertNil(model.creating)
    }

    func testANewerQuestionTakesThePlaceOfTheOneOnTheScreen() async throws {
        let model = try await show()
        model.create(.project())
        model.creating?.holdsDraft(true)
        let first = Task { await model.letDraftGo() }
        try await wait { window.attachedSheet != nil }
        let sheet = window.attachedSheet
        let stale = try XCTUnwrap(model.discardQuestion)
        let second = Task { await model.letDraftGo() }
        let isFirstLetGo = await first.value
        XCTAssertFalse(isFirstLetGo)
        model.answer(stale, letsGo: true)
        XCTAssertNotNil(model.creating, "An answer to the question before is not one to this")
        try await wait { window.attachedSheet != nil && window.attachedSheet !== sheet }
        XCTAssertTrue(model.isDiscarding)
        let buttons = views(in: window.attachedSheet).compactMap { $0 as? NSButton }
        try XCTUnwrap(buttons.first(where: \.hasDestructiveAction)).performClick(nil)
        let isSecondLetGo = await second.value
        XCTAssertTrue(isSecondLetGo)
        try await wait { !model.isDiscarding && window.attachedSheet == nil }
    }

    func testAQuestionWithNoWindowToAskOverIsAnsweredWithNo() async throws {
        let view = MacDiscardQuestion.QuestionView()
        var answers: [UUID: Bool] = [:]
        view.answered = { answers[$0] = $1 }
        let question = UUID()
        view.question = question
        try await wait { !answers.isEmpty }
        XCTAssertEqual(answers, [question: false])
        XCTAssertNil(view.question)
    }

    func testAQuestionThatGoesWithItsViewIsAnsweredWithNo() async throws {
        let model = try await show()
        model.create(.project())
        model.creating?.holdsDraft(true)
        var goes: Bool?
        Task { goes = await model.letDraftGo() }
        try await wait { window.attachedSheet != nil }
        // Whatever still holds the views may not keep the question.
        let held = window.contentViewController
        window.contentViewController = nil
        try await wait { goes == false && !model.isDiscarding && window.attachedSheet == nil }
        withExtendedLifetime(held) {}
    }

    func testAWindowEndsItsChoiceOfAParentHoweverItClosesAndLosesItToAnotherWindow() async throws {
        let projects = ScriptedCollectionScreenModel(state: CollectionState())
        let model = try await show { $0.collection = { _ in projects } }
        let closes = { projects.actions.filter { $0 == .tree(.closeMovePicker) }.count }
        func pick(_ id: String?) {
            let picker = id.map { MovePicker(projectId: $0, search: "", candidates: []) }
            projects.publish(CollectionState(tree: ProjectTreeView(picker: picker)))
        }
        pick("a")
        model.movingProjectId = "a"
        try await field()
        XCTAssertTrue(model.escape())
        try await wait { closes() == 1 }
        pick(nil)
        try await settle()
        pick("a")
        model.movingProjectId = "a"
        try await field()
        pick("b")
        try await wait { model.movingProjectId == nil }
        XCTAssertFalse(model.isCovered)
        XCTAssertEqual(closes(), 1)
    }

    func testTheSearchHandsTheKeyboardToThePanelItOpensAndItGoesBackAfterThat() async throws {
        let model = try await show { _ in }
        model.showSemp()
        let draft = try await field()
        window.makeFirstResponder(draft)
        try await wait { draft.currentEditor() != nil }
        model.showSearch()
        try await wait { draft.currentEditor() == nil }
        model.endSearch()
        model.create(.task())
        try await wait { fields.count > 1 }
        try await settle()
        XCTAssertNil(draft.currentEditor(), "The keyboard is not taken from the new panel")
        model.endCreate()
        try await wait { draft.currentEditor() != nil }
    }

    // MARK: - Bars
    func testAPageLiesUnderTheBarsAndIsToldWhereTheyAre() async throws {
        let model = try await show()
        model.open(.item(kind: .task, id: "page"), .current)
        let page = try await field()
        let sidebar = CGFloat(MacShellPreferences.sidebarDefault)
        try await wait { freeArea(of: page) == CGRect(x: sidebar, y: 0, width: 1500 - sidebar, height: 758) }
        XCTAssertEqual(place(of: page), CGRect(x: 0, y: 0, width: 1500, height: 800))
    }

    func testAPageHasTheWholeWidthWhileTheSidebarIsHidden() async throws {
        MacShellPreferences(defaults: defaults).isSidebarHidden = true
        let model = try await show()
        model.open(.item(kind: .task, id: "page"), .current)
        let page = try await field()
        try await wait { freeArea(of: page) == CGRect(x: 0, y: 0, width: 1500, height: 758) }
    }

    func testThePeekHasTheStripOverItAndNoSidebar() async throws {
        let model = try await show()
        model.open(.item(kind: .task, id: "peek"), .peek)
        let peek = try await field()
        let width = CGFloat(MacShellPreferences.peekDefault)
        try await wait { freeArea(of: peek) == CGRect(x: 1500 - width, y: 0, width: width, height: 758) }
        XCTAssertEqual(place(of: peek), CGRect(x: 1500 - width, y: 0, width: width, height: 800))
    }

    func testTheEmptyPartsOfTheStripAndOfTheSidebarTakeTheirClicksFromThePage() async throws {
        let model = try await show()
        model.open(.item(kind: .task, id: "page"), .current)
        let page = try await field()
        let place = try XCTUnwrap(pagesView(around: page))
        let frame = try XCTUnwrap(window.contentView?.superview)
        for point in [NSPoint(x: 1300, y: 780), NSPoint(x: 100, y: 780), NSPoint(x: 4, y: 400)] {
            let hit = try XCTUnwrap(frame.hitTest(point))
            XCTAssertFalse(hit.isDescendant(of: place), "\(point) hits \(hit)")
        }
        XCTAssertTrue(try XCTUnwrap(frame.hitTest(NSPoint(x: 900, y: 400))).isDescendant(of: place))
    }

    /// The part of the page of `field` that no bar covers, in the window from its bottom leading corner. The field is as
    /// wide as that part and in the middle of its height.
    private func freeArea(of field: NSView) -> CGRect {
        let frame = rect(of: field)
        return CGRect(x: frame.minX, y: 0, width: frame.width, height: frame.midY * 2)
    }

    private func rect(of view: NSView) -> CGRect { view.convert(view.bounds, to: nil) }

    private func place(of view: NSView) -> CGRect? { pagesView(around: view).map(rect) }

    private func pagesView(around view: NSView) -> MacPagesView? {
        sequence(first: view, next: \.superview).lazy.compactMap { $0 as? MacPagesView }.first
    }

    private var probe: MacDraftProbe.ProbeView? {
        views(in: window).lazy.compactMap { $0 as? MacDraftProbe.ProbeView }.first
    }

    private func key(_ code: UInt16) throws -> NSEvent {
        try XCTUnwrap(NSEvent.keyEvent(
            with: .keyDown, location: .zero, modifierFlags: [], timestamp: 0, windowNumber: window.windowNumber,
            context: nil, characters: "", charactersIgnoringModifiers: "", isARepeat: false, keyCode: code
        ))
    }

    // MARK: - Showing
    /// Pages with a field to write in, for Semp and for a task.
    private enum FieldPages: MacAreaPages {

        static func view(for destination: MacDestination, models: any ScreenModelFactory) -> AnyView? {
            switch destination {
            case .semp, .item: AnyView(FieldPage())
            default: nil
            }
        }
    }

    private struct FieldPage: NSViewRepresentable {

        func makeNSView(context: Context) -> NSTextField { NSTextField() }

        func updateNSView(_ view: NSTextField, context: Context) {}
    }

    private func show(_ script: (ScriptedScreenModelFactory) -> Void = { _ in }) async throws -> MacWindowModel {
        let models = ScriptedScreenModelFactory()
        script(models)
        let shell = MacShellModel(
            pages: MacPageFactory(models: models, areas: [FieldPages.self]),
            preferences: MacShellPreferences(defaults: defaults), defaults: defaults, signOut: {}
        )
        let model = MacWindowModel(shell: shell, destination: .inbox)
        window.isReleasedWhenClosed = false
        let controller = NSHostingController(rootView: MacShellView(window: model, shell: shell))
        controller.sizingOptions = []
        window.contentViewController = controller
        window.setContentSize(NSSize(width: 1500, height: 800))
        window.orderFrontRegardless()
        try await settle()
        return model
    }

    private var fields: [NSTextField] {
        views(in: window).compactMap { $0 as? NSTextField }.filter(\.isEditable)
    }

    /// Every view of the window, the last ones of each view first.
    private func views(in window: NSWindow?) -> [NSView] {
        var waiting = window?.contentView.map { [$0] } ?? []
        var found: [NSView] = []
        while let view = waiting.popLast() {
            found.append(view)
            waiting += view.subviews
        }
        return found
    }

    @discardableResult
    private func field() async throws -> NSTextField {
        try await wait { !fields.isEmpty }
        return try XCTUnwrap(fields.first)
    }

    private func settle() async throws { try await Task.sleep(for: .milliseconds(150)) }

    private func wait(_ holds: () -> Bool) async throws {
        for _ in 0..<300 where !holds() { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertTrue(holds())
    }
}
