import AppKit
import CoreKit
import MacKit
@testable import MacNotes
import SwiftUI
import XCTest

@MainActor
final class MacNotesPagesTests: XCTestCase {

    func testTheAreaShowsItsOwnPagesAndLeavesTheOthersToTheirAreas() {
        let models = ScriptedScreenModelFactory()
        XCTAssertNotNil(MacNotesPages.view(for: .note(itemId: "n1"), models: models))
        XCTAssertNil(MacNotesPages.view(for: .habits, models: models))
    }

    func testAPageOfATenantAsksItsModelsAndNeverThePersonalOnes() async throws {
        for spaceId in [nil, "s"] {
            let models = ScriptedScreenModelFactory()
            var asked: [String?] = []
            models.noteEditor = { _ in
                asked.append(nil)
                return ScriptedNoteEditorScreenModel(state: NoteEditorState(phase: .loading, maxIndent: 5))
            }
            models.space = { id in
                let space = ScriptedSpaceScreenModelFactory(id)
                space.noteEditor = { _ in
                    asked.append(id)
                    return ScriptedNoteEditorScreenModel(state: NoteEditorState(phase: .loading, maxIndent: 5))
                }
                return space
            }
            let destination = MacDestination.note(itemId: "n1", spaceId: spaceId)
            let view = try XCTUnwrap(MacNotesPages.view(for: destination, models: models))
            let window = NSWindow(
                contentRect: NSRect(x: 0, y: 0, width: 600, height: 400), styleMask: .titled, backing: .buffered,
                defer: false
            )
            window.isReleasedWhenClosed = false
            window.contentView = NSHostingView(rootView: view)
            window.orderFrontRegardless()
            for _ in 0..<300 where asked.isEmpty { try await Task.sleep(for: .milliseconds(10)) }
            XCTAssertEqual(asked, [spaceId])
            window.close()
        }
    }
}
