import SharedSDK
import XCTest

@testable import CoreKit

/// The question before something of the person's own goes into a shared project, the health record a project shows,
/// and what answers them.
@MainActor
final class SharedBringMappingTests: XCTestCase {

    func testEveryKindAndPhaseOfTheQuestionIsMapped() {
        let kinds: [(SharedSDK.BringKind, CoreKit.BringKind)] = [
            (.person, .person), (.company, .company), (.healthRecord, .healthRecord),
        ]
        let phases: [(SharedSDK.BringPhase, CoreKit.BringPhase)] = [
            (.asking, .asking), (.bringing, .bringing), (.failed, .failed),
        ]
        for (kotlinKind, kind) in kinds {
            for (kotlinPhase, phase) in phases {
                let question = SharedSDK.BringQuestion(
                    name: "Jana", kind: kotlinKind, hasNotes: true, companies: 2, files: 3, phase: kotlinPhase
                )
                XCTAssertEqual(
                    CoreKit.BringQuestion(question),
                    CoreKit.BringQuestion(
                        name: "Jana", kind: kind, hasNotes: true, companies: 2, files: 3, phase: phase
                    )
                )
            }
        }
        XCTAssertEqual(kinds.count, CoreKit.BringKind.allCases.count)
        XCTAssertEqual(phases.count, CoreKit.BringPhase.allCases.count)
    }

    func testTheRecordAndItsTakeOutAreMapped() {
        XCTAssertEqual(
            CoreKit.SharedRecord(
                SharedSDK.SharedRecord(userId: "u1", displayName: nil, mine: false, canRemove: true)
            ),
            CoreKit.SharedRecord(userId: "u1", displayName: nil, mine: false, canRemove: true)
        )
        XCTAssertEqual(
            CoreKit.RecordTakeOut(SharedSDK.RecordTakeOut(projectName: "Cottage", others: true)),
            CoreKit.RecordTakeOut(projectName: "Cottage", others: true)
        )
    }

    func testTheAnswersOfAnItemAndACollectionReachKotlin() {
        let item: [(CoreKit.ItemAction, any SharedSDK.ItemAction)] = [
            (.confirmBring, SharedSDK.ItemActionConfirmBring.shared),
            (.linkOnlyForMe, SharedSDK.ItemActionLinkOnlyForMe.shared),
            (.dismissBring, SharedSDK.ItemActionDismissBring.shared),
            (.confirmTakeOut, SharedSDK.ItemActionConfirmTakeOut.shared),
            (.dismissTakeOut, SharedSDK.ItemActionDismissTakeOut.shared),
        ]
        for (native, kotlin) in item {
            XCTAssertTrue(SharedItemScreenModel.action(native) === kotlin)
        }
        let collection: [(CoreKit.CollectionAction, any SharedSDK.CollectionAction)] = [
            (.confirmBring, SharedSDK.CollectionActionConfirmBring.shared),
            (.linkOnlyForMe, SharedSDK.CollectionActionLinkOnlyForMe.shared),
            (.dismissBring, SharedSDK.CollectionActionDismissBring.shared),
        ]
        for (native, kotlin) in collection {
            XCTAssertTrue(SharedCollectionScreenModel.action(native) === kotlin)
        }
    }

    func testOwnPeopleSearchCarriesTheTextToBothViewModels() {
        XCTAssertEqual(
            SharedItemDetailsScreenModel.action(.searchOwnPeople("Ada")) as? NSObject,
            SharedSDK.ItemDetailsActionSearchOwnPeople(text: "Ada")
        )
        XCTAssertEqual(
            SharedTranscriptScreenModel.action(.searchOwnPeople("Ada")) as? NSObject,
            SharedSDK.TranscriptActionSpeakerSearchOwnPeople(text: "Ada")
        )
    }

    func testTheAnswersOfTheDetailsAndATranscriptReachKotlin() {
        let details: [(CoreKit.ItemDetailsAction, any SharedSDK.ItemDetailsAction)] = [
            (.confirmBring, SharedSDK.ItemDetailsActionConfirmBring.shared),
            (.linkOnlyForMe, SharedSDK.ItemDetailsActionLinkOnlyForMe.shared),
            (.dismissBring, SharedSDK.ItemDetailsActionDismissBring.shared),
        ]
        for (native, kotlin) in details {
            XCTAssertTrue(SharedItemDetailsScreenModel.action(native) === kotlin)
        }
        let transcript: [(CoreKit.TranscriptAction, any SharedSDK.TranscriptAction)] = [
            (.confirmBring, SharedSDK.TranscriptActionConfirmBring.shared),
            (.dismissBring, SharedSDK.TranscriptActionDismissBring.shared),
        ]
        for (native, kotlin) in transcript {
            XCTAssertTrue(SharedTranscriptScreenModel.action(native) === kotlin)
        }
    }
}
