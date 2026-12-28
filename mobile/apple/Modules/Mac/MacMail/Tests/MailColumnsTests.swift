@testable import MacMail
import XCTest

final class MailColumnsTests: XCTestCase {

    private func columns(_ width: CGFloat, folders: Bool = true, list: CGFloat = 330) -> MailColumns {
        MailColumns(width: width, showsFolders: folders, folderWidth: 200, listWidth: list)
    }

    func testThreeColumnsBecomeTwoAndThenOne() {
        XCTAssertEqual(columns(1040).folders, 200)
        XCTAssertEqual(columns(1040).list, 330)
        XCTAssertNil(columns(819).folders)
        XCTAssertEqual(columns(819).list, 330)
        XCTAssertNil(columns(649).list)
        XCTAssertNil(columns(1040, folders: false).folders)
    }

    func testTheConversationNeverGetsLessThanItNeeds() {
        for width in stride(from: CGFloat(650), through: 1600, by: 25) {
            let columns = columns(width, list: 480)
            let list = columns.list ?? 0
            XCTAssertGreaterThanOrEqual(width - (columns.folders ?? 0) - list, MailColumns.conversationMinimum)
            XCTAssertGreaterThanOrEqual(list, MailColumns.listRange.lowerBound)
            XCTAssertGreaterThanOrEqual(columns.folders ?? .infinity, MailColumns.folderRange.lowerBound)
        }
    }

    func testTheFoldersFloatOnlyWhereTheirColumnDoesNotFit() {
        XCTAssertTrue(MailColumns.fitsFolders(820))
        XCTAssertNotNil(columns(820).folders)
        XCTAssertFalse(MailColumns.fitsFolders(819))
    }
}
