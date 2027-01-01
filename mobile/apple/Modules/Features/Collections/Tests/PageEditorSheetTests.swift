import CoreKit
import SwiftUI
import XCTest

@testable import CollectionsFeature

final class PageEditorSheetTests: XCTestCase {

    @MainActor
    func testADraftIsSavedOverThePageTheSheetWasOpenedWith() {
        let opened = PageView(status: .ready, markdown: "# Old", failure: nil, version: "\"v1\"")

        XCTAssertEqual(
            PageEditorSheet.saving("# New", over: opened),
            .save(markdown: "# New", version: "\"v1\"", base: "# Old")
        )
    }

    /// The pages of both layouts: that of a book or a film and that of every other item which is not a project.
    @MainActor
    func testTheSheetStaysWithItsDraftWhenTheMarksOfAReplyComeAndGo() async throws {
        for databaseKey in [DatabaseKey.people, DatabaseKey.books] {
            let page = try ItemPageWindow(databaseKey: databaseKey)
            defer { page.close() }
            try await eventually { page.sheetText != nil }
            try await page.settle()
            let sheet = try XCTUnwrap(page.sheet, databaseKey)
            let text = try XCTUnwrap(page.sheetText, databaseKey)
            XCTAssertEqual(text.text, "# Old", databaseKey)
            text.insertText(" and typed")
            let draft = try XCTUnwrap(text.text)
            XCTAssertTrue(draft.contains(" and typed"), databaseKey)

            page.mark(true, markdown: "# Written by the reply")
            try await eventually { page.markedPages > 0 }
            XCTAssertGreaterThan(page.markedPages, 0, "\(databaseKey): the page under the sheet shows its marks")
            try await page.settle()
            XCTAssertTrue(page.sheet === sheet, "\(databaseKey): the marks came")
            XCTAssertEqual(page.sheetText?.text, draft, databaseKey)

            page.mark(false, markdown: "# Written by the reply")
            try await eventually { !page.showsMarks }
            XCTAssertFalse(page.showsMarks, databaseKey)
            try await page.settle()
            XCTAssertTrue(page.sheet === sheet, "\(databaseKey): the marks went")
            XCTAssertEqual(page.sheetText?.text, draft, databaseKey)
        }
    }
}

/// A window of the test host with the screen of one item in it, opened with the editor of its page.
@MainActor
private final class ItemPageWindow {

    // MARK: - Properties
    private let window: UIWindow
    private let model: ScriptedItemScreenModel
    private let viewModel: ItemViewModel
    /// How many editors with the marks the screen made.
    private(set) var markedPages = 0

    var showsMarks: Bool { viewModel.state.changesMarked }

    var sheet: UIViewController? { window.rootViewController?.presentedViewController }

    /// The text view of the sheet, not one of the page under it.
    var sheetText: UITextView? {
        var waiting: [UIView] = (sheet?.viewIfLoaded).map { [$0] } ?? []
        while let view = waiting.popLast() {
            if let text = view as? UITextView { return text }
            waiting += view.subviews
        }
        return nil
    }

    // MARK: - Init
    init(databaseKey: String) throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        window = UIWindow(windowScene: scene)
        model = ScriptedItemScreenModel(
            state: ItemState(
                phase: .content,
                header: ItemHeader(
                    itemId: "i1",
                    databaseId: "db",
                    databaseKey: databaseKey,
                    databaseName: "Name",
                    icon: nil,
                    color: nil,
                    title: "T"
                ),
                page: PageView(status: .ready, markdown: "# Old", failure: nil, version: "\"v1\"")
            )
        )
        let viewModel = ItemViewModel(itemId: "i1", model: model, router: RouterSpy())
        self.viewModel = viewModel
        let screen = ItemScreen(
            viewModel: viewModel,
            isEditingPage: true,
            makeNote: { [weak self] _ in
                self?.markedPages += 1
                return ScriptedNoteEditorScreenModel(state: NoteEditorState(phase: .content, maxIndent: 0))
            }
        )
        window.rootViewController = UIHostingController(rootView: NavigationStack { screen })
        window.makeKeyAndVisible()
    }

    // MARK: - Methods
    /// A reply changed the page, and the person has its changes shown or hidden.
    func mark(_ isMarked: Bool, markdown: String) {
        var state = model.state
        state.changesMarked = isMarked
        state.page = PageView(status: .ready, markdown: markdown, failure: nil, version: "\"v2\"")
        model.publish(state)
    }

    /// Waits as long as a sheet takes to open or to close: that it stays has no event to wait for.
    func settle() async throws {
        try await Task.sleep(for: .seconds(1))
    }

    func close() {
        window.isHidden = true
        window.rootViewController = nil
    }
}
