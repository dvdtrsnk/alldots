import CoreKit
import XCTest

@testable import CollectionsFeature

final class MemberFieldTests: XCTestCase {

    // MARK: - Properties
    private let format = FieldFormat(locale: Locale(identifier: "en_US"))
    private let anna = MemberView(userId: "u1", name: "Anna", former: false)
    private let bob = MemberView(userId: "u2", name: "Bob", former: false)
    private let carl = MemberView(userId: "u3", name: "Carl", former: true)

    private func field(
        _ kind: FieldKind = .member,
        _ content: FieldContent = .empty,
        editable: Bool = true
    ) -> FieldView {
        FieldView(
            propertyKey: "assignee",
            name: "Assignee",
            kind: kind,
            content: content,
            options: [],
            editable: editable,
            origin: nil
        )
    }

    // MARK: - Names
    func testTheNamesOfActiveMembersAreJoinedByAComma() {
        XCTAssertEqual(format.memberNames([anna, bob]), "Anna, Bob")
        XCTAssertEqual(format.text(for: .members([anna])), "Anna")
    }

    func testAFormerMemberIsMarkedAndAnActiveOneIsNot() {
        let names = format.memberNames([anna, carl])
        XCTAssertTrue(names.hasPrefix("Anna, Carl"), names)
        XCTAssertNotEqual(names, "Anna, Carl", "A former member says so")
        XCTAssertFalse(names.contains("%"), "The placeholder is filled")
        XCTAssertEqual(format.memberName(anna), "Anna")
        XCTAssertNotEqual(format.memberName(carl), "Carl")
    }

    func testNoMembersHaveNoText() {
        XCTAssertEqual(format.memberNames([]), "")
        XCTAssertNil(format.text(for: .members([])))
        XCTAssertEqual(format.subtitle([.members([])]), "")
    }

    // MARK: - Picking
    func testOnlyAnEditableMemberFieldOpensThePicker() {
        let cases: [(field: FieldView, picks: Bool)] = [
            (field(.member, .members([anna]), editable: true), true),
            (field(.member, .empty, editable: true), true),
            (field(.member, .members([anna]), editable: false), false),
            (field(.relation, .members([anna]), editable: true), false),
            (field(.text, .text("Anna"), editable: true), false)
        ]
        for (field, picks) in cases {
            XCTAssertEqual(FieldRowView.canPickMembers(field: field), picks, "\(field.kind) \(field.editable)")
        }
    }

    func testThePickerStartsWithTheUserIdsOfTheMembersTheFieldHolds() {
        XCTAssertEqual(FieldRowView.memberIds(of: .members([anna, carl])), ["u1", "u3"])
        XCTAssertEqual(FieldRowView.memberIds(of: .empty), [])
        XCTAssertEqual(FieldRowView.members(of: .text("Anna")), [])
    }

    func testAMemberFieldIsNeverSavedAsText() {
        XCTAssertNil(FieldRowView.edit(saving: "", into: field(.member, .members([anna])), format: format))
    }

    @MainActor
    func testTheChosenMembersAreForwardedAsOneEdit() {
        let model = ScriptedItemScreenModel(state: ItemState())
        let viewModel = ItemViewModel(itemId: "i1", model: model, router: RouterSpy())
        viewModel.send(.edit(.setMembers(propertyKey: "assignee", userIds: ["u1", "u2"])))
        viewModel.send(.edit(.setMembers(propertyKey: "assignee", userIds: [])))
        XCTAssertEqual(model.actions, [
            .edit(.setMembers(propertyKey: "assignee", userIds: ["u1", "u2"])),
            .edit(.setMembers(propertyKey: "assignee", userIds: []))
        ])
    }

    // MARK: - Attribution
    private func lines(_ attribution: Attribution?, inSpace: Bool = true) -> AttributionLines {
        AttributionLines(attribution, inSpace: inSpace, format: format)
    }

    func testBothMembersGiveTwoLinesInOrder() {
        let result = lines(Attribution(createdBy: anna, lastChangedBy: bob)).lines
        XCTAssertEqual(result.map(\.kind), [.createdBy, .lastChangedBy])
        XCTAssertTrue(result[0].text.contains("Anna"), result[0].text)
        XCTAssertTrue(result[1].text.contains("Bob"), result[1].text)
        XCTAssertFalse(result.contains { $0.text.contains("%") })
    }

    func testAMemberNobodyHoldsGivesNoLine() {
        XCTAssertEqual(lines(Attribution(createdBy: anna, lastChangedBy: nil)).lines.map(\.kind), [.createdBy])
        XCTAssertEqual(lines(Attribution(createdBy: nil, lastChangedBy: bob)).lines.map(\.kind), [.lastChangedBy])
        XCTAssertEqual(lines(Attribution(createdBy: nil, lastChangedBy: nil)).lines, [])
        XCTAssertEqual(lines(nil).lines, [])
    }

    func testAFormerMemberIsMarkedInTheLine() {
        let text = lines(Attribution(createdBy: carl, lastChangedBy: nil)).lines.first?.text ?? ""
        XCTAssertTrue(text.contains(format.memberName(carl)), text)
        XCTAssertNotEqual(format.memberName(carl), "Carl")
    }

    func testAPersonalItemShowsNoAttribution() {
        let attribution = Attribution(createdBy: anna, lastChangedBy: bob)
        XCTAssertEqual(lines(attribution, inSpace: false).lines, [])
        XCTAssertEqual(AttributionLines(ItemState(inSpace: false, attribution: attribution)).lines, [])
        XCTAssertEqual(AttributionLines(ItemState(inSpace: true, attribution: attribution)).lines.count, 2)
    }

    func testEachLineHasItsOwnIdentifier() {
        XCTAssertEqual(AttributionSection.identifier(of: .createdBy), CollectionsIdentifiers.createdByRow)
        XCTAssertEqual(AttributionSection.identifier(of: .lastChangedBy), CollectionsIdentifiers.lastChangedByRow)
        XCTAssertNotEqual(CollectionsIdentifiers.createdByRow, CollectionsIdentifiers.lastChangedByRow)
    }
}
