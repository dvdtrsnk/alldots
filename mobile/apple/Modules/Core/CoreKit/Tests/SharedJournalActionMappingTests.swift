import SharedSDK
import XCTest

@testable import CoreKit

/// Checks every action, effect and shared value the diary bridges map, with Kotlin values built here.
@MainActor
final class SharedJournalActionMappingTests: XCTestCase {

    // MARK: - Diary
    func testActionsWithoutArgumentsMapToTheirKotlinObjects() {
        XCTAssertTrue(SharedJournalScreenModel.action(.retry) is SharedSDK.JournalActionRetry)
        XCTAssertTrue(SharedJournalScreenModel.action(.goToday) is SharedSDK.JournalActionGoToday)
        XCTAssertTrue(SharedJournalScreenModel.action(.openInbox) is SharedSDK.JournalActionOpenInbox)
        XCTAssertTrue(
            SharedJournalScreenModel.action(.closeAttachment) is SharedSDK.JournalActionCloseAttachment
        )
    }

    func testOpeningAnAttachmentCarriesTheEntryAndTheAttachment() throws {
        let open = try XCTUnwrap(
            SharedJournalScreenModel.action(.openAttachment(entryId: "i1", attachmentId: "a1"))
                as? SharedSDK.JournalActionOpenAttachment
        )
        XCTAssertEqual(open.entryId, "i1")
        XCTAssertEqual(open.attachmentId, "a1")
    }

    func testTheTextOfAnInboxItemIsWrittenOnlyWhenItSaysSomethingElse() {
        let cases: [(stored: String?, typed: String, written: String?)] = [
            (nil, "", nil), (nil, " \n", nil), ("Milk", "Milk", nil), (" Milk\n", "Milk ", nil),
            (nil, "Milk ", "Milk"), ("Milk", "Bread", "Bread"), ("Milk", " ", "")
        ]
        for (stored, typed, written) in cases {
            XCTAssertEqual(JournalInboxItem(id: "i1", text: stored).changedText(from: typed), written, typed)
        }
    }

    func testTheStateCarriesTheAttachmentPreview() {
        let preview = SharedSDK.AttachmentPreviewState(attachmentId: "a1", phase: .opening, path: nil, failure: nil)
        let state = SharedJournalScreenModel.state(JournalKotlin.state(.content, attachment: preview))
        XCTAssertEqual(state.attachment, AttachmentPreview(attachmentId: "a1", phase: .opening))
        XCTAssertNil(SharedJournalScreenModel.state(JournalKotlin.state(.content)).attachment)
    }

    func testOpeningAPageCarriesItsPeriod() throws {
        let kinds: [(CoreKit.JournalPeriodKind, SharedSDK.JournalPeriodKind)] = [
            (.day, .day), (.week, .week), (.month, .month), (.quarter, .quarter), (.year, .year)
        ]
        for (swift, kotlin) in kinds {
            let action = SharedJournalScreenModel.action(.openPage(JournalPageRef(kind: swift, period: "key")))
            let open = try XCTUnwrap(action as? SharedSDK.JournalActionOpenPage)
            XCTAssertEqual(open.ref, SharedSDK.JournalPageRef(kind: kotlin, period: "key"))
        }
    }

    // MARK: - Periods outside the state
    func testASelectionNamesItsPage() {
        XCTAssertEqual(
            CoreKit.JournalSelection(kind: .month, start: "2026-10-01").page,
            JournalPageRef(kind: .month, period: "2026-10")
        )
        XCTAssertNil(CoreKit.JournalSelection(kind: .day, start: "").page)
    }

    func testAYearPastTheAxisIsACellLikeTheOthers() {
        let year = CoreKit.JournalSelection(kind: .year, start: "2031-01-01")
        XCTAssertEqual(
            JournalAxisCell.year(2031, selection: year, today: "2030-12-31"),
            JournalAxisCell(
                kind: .year, start: "2031-01-01", year: 2031, quarter: 1, month: 1, day: 1, weekday: 3, onPath: true,
                current: true, today: false
            )
        )
        XCTAssertNil(JournalAxisCell.year(10_000, selection: year, today: "2030-12-31"))
    }

    func testNavigationActionsCarryTheirArguments() throws {
        let select = try XCTUnwrap(
            SharedJournalScreenModel.action(.select(kind: .quarter, start: "2026-10-01"))
                as? SharedSDK.JournalActionSelect
        )
        XCTAssertEqual(select.kind, .quarter)
        XCTAssertEqual(select.start, "2026-10-01")
        let event = try XCTUnwrap(
            SharedJournalScreenModel.action(.openEvent(id: "e")) as? SharedSDK.JournalActionOpenEvent
        )
        XCTAssertEqual(event.id, "e")
        let target = try XCTUnwrap(
            SharedJournalScreenModel.action(.openInboxTarget(entryId: "i1")) as? SharedSDK.JournalActionOpenInboxTarget
        )
        XCTAssertEqual(target.entryId, "i1")
        let around = try XCTUnwrap(
            SharedJournalScreenModel.action(.showAxisAround(day: "2029-03-10"))
                as? SharedSDK.JournalActionShowAxisAround
        )
        XCTAssertEqual(around.day, "2029-03-10")
        let turn = try XCTUnwrap(SharedJournalScreenModel.action(.turn(steps: -2)) as? SharedSDK.JournalActionTurn)
        XCTAssertEqual(turn.steps, -2)
    }

    func testEffectsMapEveryCase() {
        XCTAssertEqual(
            SharedJournalScreenModel.effect(SharedSDK.JournalEffectOpenEvent(id: "e")),
            .openEvent(id: "e")
        )
        XCTAssertEqual(SharedJournalScreenModel.effect(SharedSDK.JournalEffectOpenInbox.shared), .openInbox)
        XCTAssertEqual(
            SharedJournalScreenModel.effect(SharedSDK.JournalEffectOpenItem(itemId: "t1", databaseKey: nil)),
            .openItem(itemId: "t1", databaseKey: nil)
        )
    }

    // MARK: - Values
    func testPeriodKindsMapBothWays() {
        let pairs: [(SharedSDK.JournalPeriodKind, CoreKit.JournalPeriodKind)] = [
            (.year, .year), (.quarter, .quarter), (.month, .month), (.week, .week), (.day, .day)
        ]
        for (shared, native) in pairs {
            XCTAssertEqual(CoreKit.JournalPeriodKind(shared), native)
            XCTAssertEqual(native.shared, shared)
        }
    }

    func testInboxStatusesMapEveryCase() {
        let pairs: [(SharedSDK.JournalInboxStatus, CoreKit.JournalInboxStatus)] = [
            (.none, .none), (.waiting, .waiting), (.pending, .pending), (.failed, .failed),
            (.needsClarification, .needsClarification),
            (.proposed, .proposed), (.confirmed, .confirmed), (.rejected, .rejected), (.invalid, .invalid)
        ]
        for (shared, native) in pairs { XCTAssertEqual(CoreKit.JournalInboxStatus(shared), native) }
    }
}
