import CoreKit
import XCTest

@testable import TasksFeature

/// The offer to move a personal event into a space and the words of its sheet. What decides who is offered which
/// spaces and what a refusal is, is the shared layer's.
final class ShareToSpaceTests: XCTestCase {

    private let family = ShareSpace(id: "s1", name: "Family")

    // MARK: - Offer
    func testAPersonalEventOnAWritableAccountCalendarIsOfferedToAPersonWhoWritesToASpace() {
        let state = event(canShare: true, spaces: [family])
        XCTAssertTrue(state.offersShare)
    }

    func testNothingIsOfferedWithoutACalendarThatCanShareOrASpaceToShareInto() {
        let cases: [(String, ItemDetailsState)] = [
            ("a read-only or local calendar", event(canShare: false, spaces: [family])),
            ("no space to write to", event(canShare: true, spaces: [])),
            ("a task", event(canShare: true, spaces: [family], kind: .task)),
            ("an event of a space", event(canShare: true, spaces: [family], inSpace: true))
        ]
        for (name, state) in cases {
            XCTAssertFalse(state.offersShare, name)
        }
    }

    private func event(
        canShare: Bool,
        spaces: [ShareSpace],
        kind: ItemKind = .event,
        inSpace: Bool = false
    ) -> ItemDetailsState {
        ItemDetailsState(
            phase: .content,
            kind: kind,
            inSpace: inSpace,
            sharing: EventSharingState(canShare: canShare, spaces: spaces)
        )
    }

    // MARK: - Words
    func testEveryRefusalHasAMessageInEnglishAndCzech() throws {
        for refusal in EventShareRefusal.allCases {
            XCTAssertFalse(refusal.message.isEmpty, "\(refusal)")
        }
        let keys = ["details.share", "share.title", "share.space", "share.project", "share.noProject",
                    "share.projects.failed", "share.private", "share.private.hint", "share.submit",
                    "share.confirm.title", "share.confirm.message", "share.confirm.action", "share.refusal.title",
                    "share.refusal.notFound", "share.refusal.spaceReadOnly", "share.refusal.notAccountCalendar",
                    "share.refusal.readOnlyCalendar", "share.refusal.invitation", "share.refusal.linkedContent",
                    "share.refusal.projectNotInSpace"]
        for key in keys {
            let english = try text(key, language: "en")
            let czech = try text(key, language: "cs")
            XCTAssertNotEqual(english, "<missing>", key)
            XCTAssertNotEqual(czech, "<missing>", key)
            XCTAssertNotEqual(english, czech, key)
        }
    }

    func testTheMessagesOfTheRefusalsDiffer() {
        let messages = EventShareRefusal.allCases.map(\.message)
        XCTAssertEqual(Set(messages).count, messages.count)
    }

    private func text(_ key: String, language: String) throws -> String {
        let path = try XCTUnwrap(Bundle.module.path(forResource: language, ofType: "lproj"), language)
        let bundle = try XCTUnwrap(Bundle(path: path), language)
        return bundle.localizedString(forKey: key, value: "<missing>", table: nil)
    }
}
