import SharedSDK
import XCTest

@testable import CoreKit

/// Checks the item bridge's actions, which are grouped as the Kotlin ones are.
final class SharedItemActionMappingTests: XCTestCase {

    // MARK: - Tests
    @MainActor
    func testItemMapsTheTopLevelActions() {
        let action = SharedItemScreenModel.action
        XCTAssertEqual(action(.retry) as? NSObject, SharedSDK.ItemActionRetry.shared)
        XCTAssertEqual(action(.refresh) as? NSObject, SharedSDK.ItemActionRefresh.shared)
        XCTAssertEqual(action(.dismissWriteFailure) as? NSObject, SharedSDK.ItemActionDismissWriteFailure.shared)
    }

    @MainActor
    func testItemMapsEachEditAction() {
        let action = { SharedItemScreenModel.action(.edit($0)) as? NSObject }
        XCTAssertEqual(action(.rename("New")), SharedSDK.ItemActionEditRename(title: "New", shown: nil))
        XCTAssertEqual(
            action(.rename("New", shown: "Old")),
            SharedSDK.ItemActionEditRename(title: "New", shown: "Old")
        )
        XCTAssertEqual(
            action(.setText(propertyKey: "note", text: "x")),
            SharedSDK.ItemActionEditSetText(propertyKey: "note", text: "x", shown: nil)
        )
        XCTAssertEqual(
            action(.setText(propertyKey: "note", text: "x", shown: "y")),
            SharedSDK.ItemActionEditSetText(propertyKey: "note", text: "x", shown: "y")
        )
        XCTAssertEqual(
            action(.setNumber(propertyKey: "budget", number: 5.5)),
            SharedSDK.ItemActionEditSetNumber(propertyKey: "budget", number: KotlinDouble(double: 5.5), shown: nil)
        )
        XCTAssertEqual(
            action(.setNumber(propertyKey: "budget", number: nil, shown: "3")),
            SharedSDK.ItemActionEditSetNumber(propertyKey: "budget", number: nil, shown: "3")
        )
        XCTAssertEqual(
            action(.setFlag(propertyKey: "pinned", isOn: true)),
            SharedSDK.ItemActionEditSetFlag(propertyKey: "pinned", on: true)
        )
        XCTAssertEqual(
            action(.setChoices(propertyKey: "status", keys: ["done"])),
            SharedSDK.ItemActionEditSetChoices(propertyKey: "status", keys: ["done"], shown: nil)
        )
        XCTAssertEqual(
            action(.setChoices(propertyKey: "status", keys: ["done"], shown: [])),
            SharedSDK.ItemActionEditSetChoices(propertyKey: "status", keys: ["done"], shown: [])
        )
        XCTAssertEqual(
            action(.toggleChoice(propertyKey: "tags", key: "a")),
            SharedSDK.ItemActionEditToggleChoice(propertyKey: "tags", key: "a")
        )
        XCTAssertEqual(
            action(.addTarget(propertyKey: "company", targetId: "c1")),
            SharedSDK.ItemActionEditAddTarget(propertyKey: "company", targetId: "c1")
        )
    }

    @MainActor
    func testItemMapsEachEditOfAChoiceAndALink() {
        let action = { SharedItemScreenModel.action(.edit($0)) as? NSObject }
        XCTAssertEqual(
            action(.addChoice(propertyKey: "tags", label: "Client")),
            SharedSDK.ItemActionEditAddChoice(propertyKey: "tags", label: "Client")
        )
        XCTAssertEqual(
            action(.renameChoice(propertyKey: "tags", key: "client", label: "Customer")),
            SharedSDK.ItemActionEditRenameChoice(propertyKey: "tags", key: "client", label: "Customer")
        )
        XCTAssertEqual(
            action(.recolorChoice(propertyKey: "tags", key: "client", color: "#34C759")),
            SharedSDK.ItemActionEditRecolorChoice(propertyKey: "tags", key: "client", color: "#34C759")
        )
        XCTAssertEqual(
            action(.removeChoice(propertyKey: "tags", key: "client")),
            SharedSDK.ItemActionEditRemoveChoice(propertyKey: "tags", key: "client")
        )
        XCTAssertEqual(action(.unlink(propertyKey: "status")), SharedSDK.ItemActionEditUnlink(propertyKey: "status"))
        XCTAssertEqual(action(.relink(propertyKey: "status")), SharedSDK.ItemActionEditRelink(propertyKey: "status"))
        XCTAssertEqual(
            action(.removeTarget(propertyKey: "people", targetId: "x")),
            SharedSDK.ItemActionEditRemoveTarget(propertyKey: "people", targetId: "x")
        )
    }

    @MainActor
    func testItemMapsEachPickerAndPageAction() {
        let action = SharedItemScreenModel.action
        XCTAssertEqual(
            action(.picker(.open(propertyKey: "company"))) as? NSObject,
            SharedSDK.ItemActionPickerOpen(propertyKey: "company")
        )
        XCTAssertEqual(action(.picker(.search("wo"))) as? NSObject, SharedSDK.ItemActionPickerSearch(text: "wo"))
        XCTAssertEqual(
            action(.picker(.choose(targetId: "a"))) as? NSObject,
            SharedSDK.ItemActionPickerChoose(targetId: "a")
        )
        XCTAssertEqual(action(.picker(.close)) as? NSObject, SharedSDK.ItemActionPickerClose.shared)
        XCTAssertEqual(
            action(.page(.save(markdown: "# New", version: "\"v1\"", base: "# Old"))) as? NSObject,
            SharedSDK.ItemActionPageSave(markdown: "# New", version: "\"v1\"", base: "# Old")
        )
        XCTAssertEqual(action(.page(.reload)) as? NSObject, SharedSDK.ItemActionPageReload.shared)
    }

    @MainActor
    func testItemMapsEachProjectAction() {
        let action = SharedItemScreenModel.action
        XCTAssertEqual(
            action(.project(.setIncludeSubprojects(false))) as? NSObject,
            SharedSDK.ItemActionProjectSetIncludeSubprojects(include: false)
        )
        XCTAssertEqual(
            action(.project(.setIncludeSubprojects(true))) as? NSObject,
            SharedSDK.ItemActionProjectSetIncludeSubprojects(include: true)
        )
        XCTAssertEqual(
            action(.project(.closeSubprojects)) as? NSObject,
            SharedSDK.ItemActionProjectCloseSubprojects.shared
        )
        XCTAssertEqual(
            action(.project(.dismissCloseOffer)) as? NSObject,
            SharedSDK.ItemActionProjectDismissCloseOffer.shared
        )
    }

    @MainActor
    func testItemMapsEachPreviewDeletionAndNavigationAction() {
        let action = SharedItemScreenModel.action
        XCTAssertEqual(
            action(.preview(.load(propertyKey: "file"))) as? NSObject,
            SharedSDK.ItemActionPreviewLoad(propertyKey: "file")
        )
        XCTAssertEqual(action(.preview(.close)) as? NSObject, SharedSDK.ItemActionPreviewClose.shared)
        XCTAssertEqual(action(.deletion(.request)) as? NSObject, SharedSDK.ItemActionDeletionRequest.shared)
        XCTAssertEqual(action(.deletion(.cancel)) as? NSObject, SharedSDK.ItemActionDeletionCancel.shared)
        XCTAssertEqual(action(.deletion(.confirm)) as? NSObject, SharedSDK.ItemActionDeletionConfirm.shared)
        XCTAssertEqual(
            action(.navigate(.openRelated(databaseId: "f"))) as? NSObject,
            SharedSDK.ItemActionNavigateOpenRelated(databaseId: "f", projectId: nil)
        )
        XCTAssertEqual(
            action(.navigate(.openRelated(databaseId: "f", projectId: "p1"))) as? NSObject,
            SharedSDK.ItemActionNavigateOpenRelated(databaseId: "f", projectId: "p1")
        )
        XCTAssertEqual(
            action(.navigate(.openTarget(id: "a", databaseKey: "companies"))) as? NSObject,
            SharedSDK.ItemActionNavigateOpenTarget(id: "a", databaseKey: "companies")
        )
        XCTAssertEqual(
            action(.navigate(.openReturnedPage(id: "r"))) as? NSObject,
            SharedSDK.ItemActionNavigateOpenReturnedPage(id: "r")
        )
    }
}
