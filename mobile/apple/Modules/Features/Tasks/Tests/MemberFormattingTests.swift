import CoreKit
import XCTest

@testable import TasksFeature

/// How the members of a space are named, what an item says about who made it, and which of the member controls a
/// personal list, an editor and a reader of a space get.
final class MemberFormattingTests: XCTestCase {

    // MARK: - Properties
    private let eva = MemberView(userId: "u1", name: "Eva Nováková", former: false)
    private let petr = MemberView(userId: "u2", name: "petr@x.test", former: true)

    // MARK: - Names
    func testAFormerMemberIsMarkedAndAnActiveOneIsNot() {
        XCTAssertEqual(MemberFormatting.label(eva), "Eva Nováková")
        XCTAssertEqual(MemberFormatting.label(petr), "petr@x.test (former)")
    }

    func testTheAssigneesAreOneLineOrSayNobodyIsAssigned() {
        XCTAssertEqual(MemberFormatting.assignees([eva, petr]), "Eva Nováková, petr@x.test (former)")
        XCTAssertEqual(MemberFormatting.assignees([]), "Nobody")
    }

    // MARK: - Attribution
    func testTheAttributionNamesWhoCreatedAndWhoLastChangedTheItem() {
        let attribution = Attribution(createdBy: eva, lastChangedBy: petr)
        XCTAssertEqual(MemberFormatting.createdBy(attribution), "Created by Eva Nováková")
        XCTAssertEqual(MemberFormatting.lastChangedBy(attribution), "Last changed by petr@x.test (former)")
    }

    func testAMemberNobodyHoldsIsLeftOutAndNoAttributionShowsNothing() {
        let onlyCreated = Attribution(createdBy: eva, lastChangedBy: nil)
        XCTAssertEqual(MemberFormatting.createdBy(onlyCreated), "Created by Eva Nováková")
        XCTAssertNil(MemberFormatting.lastChangedBy(onlyCreated))
        let nobody = Attribution(createdBy: nil, lastChangedBy: nil)
        XCTAssertNil(MemberFormatting.createdBy(nobody))
        XCTAssertNil(MemberFormatting.lastChangedBy(nobody))
        XCTAssertNil(MemberFormatting.createdBy(nil))
        XCTAssertNil(MemberFormatting.lastChangedBy(nil))
    }

    // MARK: - Controls
    func testOnlyAnEditorOfASpaceCanOpenThePickerAndAReaderSeesTheNames() {
        let personal = SpaceControls()
        XCTAssertFalse(personal.showsAssignees)
        XCTAssertFalse(personal.canAssign)
        XCTAssertFalse(personal.showsAttribution)
        let editor = SpaceControls(inSpace: true, readOnly: false)
        XCTAssertTrue(editor.showsAssignees)
        XCTAssertTrue(editor.canAssign)
        XCTAssertTrue(editor.showsAttribution)
        let viewer = SpaceControls(inSpace: true, readOnly: true)
        XCTAssertTrue(viewer.showsAssignees)
        XCTAssertFalse(viewer.canAssign)
        XCTAssertTrue(viewer.showsAttribution)
    }

    // MARK: - Tabs
    func testAssignedToMeIsOfferedOnlyInASpace() {
        XCTAssertEqual(TasksTab.offered(inSpace: false), [.today, .planned, .all])
        XCTAssertEqual(TasksTab.offered(inSpace: true), [.today, .planned, .all, .assignedToMe])
    }

    func testEveryTabHasATitleAndAnIdentifier() {
        for tab in TasksTab.allCases {
            XCTAssertFalse(tab.title.isEmpty)
            XCTAssertFalse(tab.identifier.isEmpty)
        }
        XCTAssertEqual(TasksTab.assignedToMe.title, "Assigned to me")
        XCTAssertEqual(TasksTab.assignedToMe.identifier, "assignedToMe")
    }
}
