import CoreKit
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
}
