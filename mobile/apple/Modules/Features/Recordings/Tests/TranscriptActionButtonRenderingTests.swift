import CoreKit
import SwiftUI
import XCTest

@testable import RecordingsFeature

/// What the main button of an action item of a transcript says. The words are read from the catalog of the module, so
/// they change with the language; a key that is looked up in the catalog of the host app is not found there and drawn
/// as it is, in every language.
final class TranscriptActionButtonRenderingTests: XCTestCase {

    // MARK: - Tests
    @MainActor
    func testTheButtonOfEveryStateFollowsTheLanguage() throws {
        let rows: [(String, TranscriptActionState, Bool)] = [
            ("add task", .open, true), ("follow", .open, false), ("added", .added, true), ("noted", .noted, false)
        ]
        for (name, state, isMine) in rows {
            let english = try pixels(of: row(state, isMine: isMine), language: "en")
            let czech = try pixels(of: row(state, isMine: isMine), language: "cs")
            XCTAssertNotEqual(english, czech, "The \(name) button says the same in English and in Czech")
        }
    }

    // MARK: - Private
    private func row(_ state: TranscriptActionState, isMine: Bool) -> TranscriptActionRow {
        TranscriptActionRow(
            id: 1, text: "Send the offer", ownerLabel: nil, due: nil, state: state, isMine: isMine, busy: false
        )
    }

    @MainActor
    private func pixels(of row: TranscriptActionRow, language: String) throws -> Data {
        let model = ScriptedTranscriptScreenModel(state: TranscriptState())
        let screen = TranscriptScreen(viewModel: TranscriptViewModel(model: model, router: RouterSpy()))
        let renderer = ImageRenderer(
            content: screen.actionButton(row).environment(\.locale, Locale(identifier: language)).padding()
        )
        renderer.scale = 1
        // The first rendering of a view still settles fonts and symbols; the second is the one to compare.
        _ = renderer.cgImage
        let image = try XCTUnwrap(renderer.cgImage)
        return try XCTUnwrap(image.dataProvider?.data as Data?)
    }
}
