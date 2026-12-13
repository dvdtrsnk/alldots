import CoreKit
import SwiftUI
import XCTest

@testable import AccountFeature

/// What the Recently deleted screen draws when a tab has nothing in it. The sentence is read from the catalog of the
/// module, so it changes with the language; a key that is looked up in the catalog of the host app is not found there
/// and drawn as it is, in every language.
final class TrashScreenRenderingTests: XCTestCase {

    // MARK: - Tests
    @MainActor
    func testTheEmptySentenceOfEachTabFollowsTheLanguage() throws {
        for tab in [TrashTab.items, .databases] {
            let english = try emptySentence(tab, language: "en")
            let czech = try emptySentence(tab, language: "cs")
            XCTAssertTrue(english.hasInk, "The \(tab) tab must draw a sentence")
            XCTAssertNotEqual(english, czech, "The \(tab) tab draws the same text in English and in Czech")
        }
    }

    // MARK: - Private
    /// The rows of the screen where its empty state sits: the state is centered in the space below the tab picker, so
    /// the band around the middle of a tall frame holds its symbol and sentence and neither the picker nor the bottom.
    @MainActor
    private func emptySentence(_ tab: TrashTab, language: String) throws -> RenderedRows {
        let model = ScriptedTrashScreenModel(state: TrashState(phase: .content, tab: tab))
        let screen = TrashScreen(viewModel: TrashViewModel(model: model))
        let renderer = ImageRenderer(
            content: screen.environment(\.locale, Locale(identifier: language)).frame(width: 390, height: 780)
        )
        renderer.scale = 1
        // The first rendering of a view still settles fonts and symbols; the second is the one to compare.
        _ = renderer.cgImage
        return try XCTUnwrap(RenderedRows(XCTUnwrap(renderer.cgImage), from: 0.42, to: 0.67))
    }
}
