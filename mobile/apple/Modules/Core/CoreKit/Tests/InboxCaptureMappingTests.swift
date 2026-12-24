import SharedSDK
import XCTest

@testable import CoreKit

/// Every branch of the capture row's bridge, with the Kotlin values it maps.
@MainActor
final class InboxCaptureMappingTests: XCTestCase {

    func testTheTypesOfAnAttachmentAreTheOnesOfTheSharedLayer() {
        XCTAssertEqual(InboxCaptureAttachment.acceptedMimeTypes, SharedSDK.InboxAttachmentTypes.shared.mimeTypes)
        XCTAssertTrue(InboxCaptureAttachment.acceptedMimeTypes.contains("application/pdf"))
    }

    func testTheStateMapsItsTypesPickAttachmentAndFailure() {
        let state = SharedSDK.InboxCaptureState(
            types: [SharedSDK.InboxCaptureTypeState(id: "t1", label: "Task", emoji: "T")],
            typesPhase: .ready,
            typeId: "t1",
            attachment: SharedSDK.InboxCaptureAttachmentState(filename: "a.png", mimeType: "image/png", byteSize: 3),
            sending: true,
            failure: SharedSDK.Failed(kind: .rejected),
            changing: ["i1"],
            changeFailure: SharedSDK.InboxItemChangeFailure(kind: .unavailable, refusal: nil)
        )
        XCTAssertEqual(
            SharedInboxCaptureScreenModel.state(state),
            CoreKit.InboxCaptureState(
                types: [CoreKit.InboxCaptureType(id: "t1", label: "Task", emoji: "T")],
                typesPhase: .ready,
                typeId: "t1",
                attachment: CoreKit.InboxCaptureAttachment(filename: "a.png", mimeType: "image/png", byteSize: 3),
                sending: true,
                failure: CoreKit.Failed(kind: .rejected),
                changing: ["i1"],
                changeFailure: CoreKit.InboxItemChangeFailure(kind: .unavailable)
            )
        )
        let empty = SharedSDK.InboxCaptureState(
            types: [], typesPhase: .idle, typeId: nil, attachment: nil, sending: false, failure: nil, changing: [],
            changeFailure: nil
        )
        XCTAssertEqual(SharedInboxCaptureScreenModel.state(empty), CoreKit.InboxCaptureState())
    }

    func testAChangeFailureKeepsWhyItWasRefused() {
        let refusals: [(SharedSDK.InboxItemRefusal, CoreKit.InboxItemRefusal)] = [
            (.cardInSpace, .cardInSpace), (.cardEnteringSpace, .cardEnteringSpace)
        ]
        XCTAssertEqual(refusals.count, SharedSDK.InboxItemRefusal.allCases.count)
        for (kotlin, swift) in refusals {
            let state = SharedSDK.InboxCaptureState(
                types: [], typesPhase: .idle, typeId: nil, attachment: nil, sending: false, failure: nil, changing: [],
                changeFailure: SharedSDK.InboxItemChangeFailure(kind: .rejected, refusal: kotlin)
            )
            XCTAssertEqual(
                SharedInboxCaptureScreenModel.state(state).changeFailure,
                CoreKit.InboxItemChangeFailure(kind: .rejected, refusal: swift)
            )
        }
    }

    func testEveryPhaseMaps() {
        let phases: [(SharedSDK.InboxCapturePhase, CoreKit.InboxCapturePhase)] = [
            (.idle, .idle), (.loading, .loading), (.ready, .ready), (.failed, .failed)
        ]
        for (shared, expected) in phases {
            XCTAssertEqual(SharedInboxCaptureScreenModel.phase(shared), expected)
        }
    }

    func testActionsWithoutArgumentsMapToTheirKotlinObjects() {
        XCTAssertTrue(SharedInboxCaptureScreenModel.action(.loadTypes) is SharedSDK.InboxCaptureActionLoadTypes)
        XCTAssertTrue(
            SharedInboxCaptureScreenModel.action(.removeAttachment) is SharedSDK.InboxCaptureActionRemoveAttachment
        )
        XCTAssertTrue(
            SharedInboxCaptureScreenModel.action(.dismissFailure) is SharedSDK.InboxCaptureActionDismissFailure
        )
    }

    func testActionsCarryTheirArguments() throws {
        let pick = try XCTUnwrap(
            SharedInboxCaptureScreenModel.action(.pickType("t1")) as? SharedSDK.InboxCaptureActionPickType
        )
        XCTAssertEqual(pick.typeId, "t1")
        let none = try XCTUnwrap(
            SharedInboxCaptureScreenModel.action(.pickType(nil)) as? SharedSDK.InboxCaptureActionPickType
        )
        XCTAssertNil(none.typeId)
        let attach = try XCTUnwrap(
            SharedInboxCaptureScreenModel.action(
                .attach(filename: "a.png", mimeType: "image/png", base64: "YWJj", source: .camera)
            ) as? SharedSDK.InboxCaptureActionAttach
        )
        XCTAssertEqual(attach.filename, "a.png")
        XCTAssertEqual(attach.mimeType, "image/png")
        XCTAssertEqual(attach.base64, "YWJj")
        XCTAssertEqual(attach.source, .camera)
        let submit = try XCTUnwrap(
            SharedInboxCaptureScreenModel.action(.submit(text: "Note", day: "2026-11-16", time: "08:15"))
                as? SharedSDK.InboxCaptureActionSubmit
        )
        XCTAssertEqual(submit.text, "Note")
        XCTAssertEqual(submit.day, "2026-11-16")
        XCTAssertEqual(submit.time, "08:15")
    }

    func testChangesOfACapturedItemCarryTheirArguments() throws {
        let text = try XCTUnwrap(
            SharedInboxCaptureScreenModel.action(.editText(itemId: "i1", text: "New", stored: "Old"))
                as? SharedSDK.InboxCaptureActionEditText
        )
        XCTAssertEqual([text.itemId, text.text, text.stored], ["i1", "New", "Old"])
        let type = try XCTUnwrap(
            SharedInboxCaptureScreenModel.action(.changeType(itemId: "i1", typeId: "t2"))
                as? SharedSDK.InboxCaptureActionChangeType
        )
        XCTAssertEqual([type.itemId, type.typeId], ["i1", "t2"])
        let time = try XCTUnwrap(
            SharedInboxCaptureScreenModel.action(.changeTime(itemId: "i1", time: "09:30"))
                as? SharedSDK.InboxCaptureActionChangeTime
        )
        XCTAssertEqual([time.itemId, time.time], ["i1", "09:30"])
        let attach = try XCTUnwrap(
            SharedInboxCaptureScreenModel.action(
                .attachToItem(itemId: "i1", filename: "a.png", mimeType: "image/png", base64: "YWJj", source: .files)
            ) as? SharedSDK.InboxCaptureActionAttachToItem
        )
        XCTAssertEqual(
            [attach.itemId, attach.filename, attach.mimeType, attach.base64],
            ["i1", "a.png", "image/png", "YWJj"]
        )
        XCTAssertEqual(attach.source, .files)
        let remove = try XCTUnwrap(
            SharedInboxCaptureScreenModel.action(.removeItemAttachment(itemId: "i1", attachmentId: "a1"))
                as? SharedSDK.InboxCaptureActionRemoveItemAttachment
        )
        XCTAssertEqual([remove.itemId, remove.attachmentId], ["i1", "a1"])
        let delete = try XCTUnwrap(
            SharedInboxCaptureScreenModel.action(.deleteItem(itemId: "i2")) as? SharedSDK.InboxCaptureActionDeleteItem
        )
        XCTAssertEqual(delete.itemId, "i2")
    }

    func testEverySourceMaps() {
        XCTAssertEqual(SharedInboxCaptureScreenModel.source(.camera), .camera)
        XCTAssertEqual(SharedInboxCaptureScreenModel.source(.photoLibrary), .photoLibrary)
        XCTAssertEqual(SharedInboxCaptureScreenModel.source(.files), .files)
    }

    func testTheCapturedEffectMaps() {
        XCTAssertEqual(SharedInboxCaptureScreenModel.effect(SharedSDK.InboxCaptureEffectCaptured.shared), .captured)
        XCTAssertEqual(SharedInboxCaptureScreenModel.effect(SharedSDK.InboxCaptureEffectChanged.shared), .changed)
    }

    func testTheRealViewModelStartsIdleAndClosesWithItsBridge() async throws {
        var model: SharedInboxCaptureScreenModel? = try XCTUnwrap(
            isolatedFactory().makeInboxCapture() as? SharedInboxCaptureScreenModel
        )
        XCTAssertEqual(model?.state, CoreKit.InboxCaptureState())
        let lease = try XCTUnwrap(model?.lease)
        XCTAssertFalse(lease.isClosed)
        model = nil
        XCTAssertTrue(lease.isClosed)
    }
}
