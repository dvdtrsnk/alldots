import SharedSDK
import XCTest

@testable import CoreKit

private func noMove() -> SharedSDK.ItemMoveView {
    SharedSDK.ItemMoveView(offer: nil, working: false, preparing: false, refusal: nil, failure: nil, events: [])
}

/// Checks every branch of the item bridge's state mapping with Kotlin values built here.
final class SharedItemMappingTests: XCTestCase {

    // MARK: - Enums
    @MainActor
    func testItemMapsEveryPhase() {
        XCTAssertEqual(SharedItemScreenModel.phase(.loading), .loading)
        XCTAssertEqual(SharedItemScreenModel.phase(.content), .content)
        XCTAssertEqual(SharedItemScreenModel.phase(.error), .error)
    }

    @MainActor
    func testItemMapsEveryPageAndPreviewStatus() {
        let pages: [(SharedSDK.PageStatus, CoreKit.PageStatus)] =
            [(.loading, .loading), (.ready, .ready), (.saving, .saving), (.conflict, .conflict), (.error, .error)]
        for (kotlin, native) in pages {
            let page = SharedSDK.PageView(status: kotlin, markdown: "m", failure: .invalidData, version: "\"v1\"")
            let mapped = SharedItemScreenModel.page(page)
            XCTAssertEqual(mapped, PageView(status: native, markdown: "m", failure: .invalidData, version: "\"v1\""))
        }
        let previews: [(SharedSDK.PreviewStatus, CoreKit.PreviewStatus)] =
            [(.loading, .loading), (.ready, .ready), (.error, .error)]
        for (kotlin, native) in previews {
            let preview = SharedSDK.PreviewView(
                blobId: "b", filename: nil, mimeType: "a/b", status: kotlin, base64: nil, failure: .notFound
            )
            let mapped = SharedItemScreenModel.preview(preview)
            XCTAssertEqual(mapped.status, native)
            XCTAssertEqual(mapped.failure, .notFound)
            XCTAssertNil(mapped.filename)
        }
    }

    // MARK: - State
    @MainActor
    func testItemMapsTheHeaderTheFieldsAndTheRelatedCollections() {
        let mapped = SharedItemScreenModel.state(fullState())
        XCTAssertEqual(mapped.phase, .content)
        XCTAssertEqual(mapped.header?.title, "Alldots")
        XCTAssertEqual(mapped.header?.databaseKey, "projects")
        XCTAssertEqual(mapped.fields.map(\.propertyKey), ["status"])
        XCTAssertEqual(mapped.fields.first?.editable, false)
        XCTAssertEqual(
            mapped.related,
            [RelatedView(databaseId: "f", databaseKey: "files", name: "Files", icon: "doc", color: nil, count: 3)]
        )
        XCTAssertEqual(mapped.page, PageView(status: .ready, markdown: "# Notes", failure: nil))
        XCTAssertTrue(mapped.saving)
        XCTAssertTrue(mapped.deleted)
        XCTAssertEqual(mapped.writeFailure, ItemWriteFailure(propertyKey: "status", kind: .rejected))
        XCTAssertEqual(mapped.choiceFailure, ItemWriteFailure(propertyKey: "tags", kind: .unavailable))
        XCTAssertEqual(mapped.picture, ItemPicture(propertyKey: "cover", blobId: "b1"))
        XCTAssertEqual(mapped.swatches, [CalendarSwatch(key: "green", hex: "#34C759")])
    }

    @MainActor
    func testItemMapsWhoCreatedAndLastChangedIt() {
        XCTAssertNil(SharedItemScreenModel.state(fullState()).attribution)
        let eva = SharedSDK.MemberView(userId: "u1", name: "Eva", former: false)
        let karel = SharedSDK.MemberView(userId: "u2", name: "Karel", former: true)

        let mapped = SharedItemScreenModel.state(
            fullState(attribution: SharedSDK.Attribution(createdBy: eva, lastChangedBy: karel))
        )

        XCTAssertEqual(
            mapped.attribution,
            Attribution(
                createdBy: MemberView(userId: "u1", name: "Eva", former: false),
                lastChangedBy: MemberView(userId: "u2", name: "Karel", former: true)
            )
        )
    }

    @MainActor
    func testItemMapsThePreviewThePickerAndTheDeletion() {
        let mapped = SharedItemScreenModel.state(fullState())
        XCTAssertEqual(
            mapped.preview,
            PreviewView(
                blobId: "b",
                filename: "a.pdf",
                mimeType: "application/pdf",
                status: .ready,
                base64: "AQ==",
                failure: nil
            )
        )
        XCTAssertEqual(mapped.picker?.failure, Failed(kind: nil))
        let work = FieldTarget(id: "a1", databaseKey: "companies", title: "Work", color: nil)
        let child = FieldTarget(
            id: "p2",
            databaseKey: "projects",
            title: "Child project",
            color: "#007AFF",
            path: ["Parent project", "Child project"]
        )
        XCTAssertEqual(mapped.picker?.candidates, [work, child])
        let impact = ImpactView(
            related: [ImpactEntry(databaseKey: "files", count: 3)],
            nestedItems: 2,
            nestedPages: 1,
            takenOverValues: 4,
            seriesInstances: 5,
            attachments: 6,
            hostEvents: 7,
            subprojects: 2
        )
        XCTAssertEqual(mapped.deletion, DeletionView(loading: false, failure: nil, impact: impact, deleting: true))
    }

    @MainActor
    func testItemMapsTheProjectItsParentItsSubprojectsAndItsCloseOffer() {
        let parent = SharedSDK.ProjectLine(id: "a", title: "Parent project", color: "#34C759", closed: false,
            spaceId: nil, isShared: false)
        let child = SharedSDK.ProjectLine(id: "b", title: "Child project", color: nil, closed: true,
            spaceId: nil, isShared: false)
        let grandchild = SharedSDK.ProjectLine(id: "c", title: "Grandchild project", color: nil, closed: false,
            spaceId: nil, isShared: false)
        let view = SharedSDK.ProjectView(
            parent: parent,
            subprojects: [
                SharedSDK.SubprojectLine(project: child, depth: 1),
                SharedSDK.SubprojectLine(project: grandchild, depth: 2)
            ],
            includeSubprojects: false,
            closeOffer: SharedSDK.CloseOffer(status: "archived", count: 3),
            closing: true,
            color: "#007AFF"
        )

        let mapped = SharedItemScreenModel.project(view)

        XCTAssertEqual(mapped.color, "#007AFF")

        XCTAssertEqual(mapped.parent, ProjectLine(id: "a", title: "Parent project", color: "#34C759", closed: false))
        XCTAssertEqual(
            mapped.subprojects,
            [
                SubprojectLine(
                    project: ProjectLine(id: "b", title: "Child project", color: nil, closed: true),
                    depth: 1
                ),
                SubprojectLine(
                    project: ProjectLine(id: "c", title: "Grandchild project", color: nil, closed: false),
                    depth: 2
                )
            ]
        )
        XCTAssertEqual(mapped.subprojects.map(\.id), ["b", "c"])
        XCTAssertFalse(mapped.includeSubprojects)
        XCTAssertEqual(mapped.closeOffer, CloseOffer(count: 3))
        XCTAssertTrue(mapped.closing)
    }

    @MainActor
    func testItemMapsAProjectOnlyWhenTheItemIsOne() {
        XCTAssertNil(SharedItemScreenModel.state(fullState()).project)
        let state = SharedSDK.ItemState(
            phase: .content,
            failure: nil,
            header: nil,
            fields: [],
            related: [],
            page: SharedSDK.PageView(status: .ready, markdown: "", failure: nil, version: ""),
            preview: nil,
            picker: nil,
            deletion: nil,
            project: SharedSDK.ProjectView(
                parent: nil,
                subprojects: [],
                includeSubprojects: true,
                closeOffer: nil,
                closing: false,
                color: nil
            ),
            saving: false,
            writeFailure: nil,
            choiceFailure: nil,
            deleted: false,
            swatches: [],
            inSpace: false,
            ownsSpace: false,
            readOnly: false,
            attribution: nil,
            picture: nil, move: noMove(), calendarLock: nil, personalLinks: [], unavailableProjects: [],
            sharedRecord: nil, bring: nil, question: nil, refusal: nil, returnedPages: [], changesMarked: false
        )
        XCTAssertEqual(
            SharedItemScreenModel.state(state).project,
            ProjectView(parent: nil, subprojects: [], includeSubprojects: true, closeOffer: nil, closing: false)
        )
    }

    @MainActor
    func testItemMapsWhetherItIsInASpaceWhetherThePersonOwnsItAndWhetherTheyCanOnlyRead() {
        let flags = [(false, false, false), (true, true, false), (true, false, false), (true, false, true)]
        for (inSpace, ownsSpace, readOnly) in flags {
            let state = SharedItemScreenModel.state(
                fullState(inSpace: inSpace, ownsSpace: ownsSpace, readOnly: readOnly)
            )
            XCTAssertEqual(state.inSpace, inSpace)
            XCTAssertEqual(state.ownsSpace, ownsSpace)
            XCTAssertEqual(state.readOnly, readOnly)
        }
    }

    @MainActor
    func testItemMapsTheCalendarLockOfAnEvent() {
        XCTAssertNil(SharedItemScreenModel.state(fullState()).calendarLock)
        let locked = SharedItemScreenModel.state(fullState(calendarLock: .organizedByOthers))
        XCTAssertEqual(locked.calendarLock, .organizedByOthers)
    }

    @MainActor
    func testItemMapsAFailureAndAnUnexpectedWriteFailure() {
        let state = SharedSDK.ItemState(
            phase: .error,
            failure: .notFound,
            header: nil,
            fields: [],
            related: [],
            page: SharedSDK.PageView(status: .loading, markdown: "", failure: nil, version: ""),
            preview: nil,
            picker: nil,
            deletion: nil,
            project: nil,
            saving: false,
            writeFailure: SharedSDK.ItemWriteFailure(propertyKey: nil, kind: nil),
            choiceFailure: nil,
            deleted: false,
            swatches: [],
            inSpace: false,
            ownsSpace: false,
            readOnly: false,
            attribution: nil,
            picture: nil, move: noMove(), calendarLock: nil, personalLinks: [], unavailableProjects: [],
            sharedRecord: nil, bring: nil, question: nil, refusal: nil, returnedPages: [], changesMarked: false
        )
        let mapped = SharedItemScreenModel.state(state)
        XCTAssertEqual(mapped.phase, .error)
        XCTAssertEqual(mapped.failure, .notFound)
        XCTAssertEqual(mapped.writeFailure, ItemWriteFailure(propertyKey: nil, kind: nil))
        XCTAssertNil(mapped.choiceFailure)
        XCTAssertEqual(mapped.swatches, [])
        XCTAssertEqual(mapped.page.status, .loading)
    }

    @MainActor
    func testItemMapsTheReturnedPages() {
        let pages = [SharedSDK.ReturnedPage(id: "r", title: "Cottage", createdAt: "2026-12-20T09:00:00.000Z")]

        XCTAssertEqual(
            SharedItemScreenModel.state(fullState(returnedPages: pages)).returnedPages,
            [CoreKit.ReturnedPage(id: "r", title: "Cottage", createdAt: "2026-12-20T09:00:00.000Z")]
        )
    }

    @MainActor
    func testItemMapsTheRecordItsQuestionsAndTheOwnItemsOfThePicker() {
        let state = SharedItemScreenModel.state(
            fullState(
                own: [
                    SharedSDK.TargetView(id: "o1", databaseKey: "people", title: "Jana", color: nil, path: [],
                        spaceId: nil, isShared: false)
                ],
                sharedRecord: SharedSDK.SharedRecord(userId: "u1", displayName: "Eva", mine: false, canRemove: true),
                bring: kotlinBringQuestion,
                question: SharedSDK.RecordTakeOut(projectName: "Cottage", others: true),
                refusal: .recordLocked
            )
        )

        XCTAssertEqual(state.picker?.own, [FieldTarget(id: "o1", databaseKey: "people", title: "Jana", color: nil)])
        XCTAssertEqual(
            state.sharedRecord,
            CoreKit.SharedRecord(userId: "u1", displayName: "Eva", mine: false, canRemove: true)
        )
        XCTAssertEqual(state.bring, mappedBringQuestion)
        XCTAssertEqual(state.question, CoreKit.RecordTakeOut(projectName: "Cottage", others: true))
        XCTAssertEqual(state.refusal, .recordLocked)
    }

    // MARK: - Effects
    @MainActor
    func testItemMapsEachEffect() {
        let effect = SharedItemScreenModel.effect
        XCTAssertEqual(
            effect(SharedSDK.ItemEffectOpenItem(itemId: "a", databaseKey: nil, spaceId: nil)),
            .openItem(itemId: "a", databaseKey: nil)
        )
        let filtered = SharedSDK.ItemEffectOpenCollection(
            databaseId: "f",
            databaseKey: "files",
            filterJson: "{}",
            relationKey: nil
        )
        XCTAssertEqual(
            effect(filtered),
            .openCollection(databaseId: "f", databaseKey: "files", filterJson: "{}", relationKey: nil)
        )
        let bare = SharedSDK.ItemEffectOpenCollection(
            databaseId: "f",
            databaseKey: nil,
            filterJson: nil,
            relationKey: "projects"
        )
        XCTAssertEqual(
            effect(bare),
            .openCollection(databaseId: "f", databaseKey: nil, filterJson: nil, relationKey: "projects")
        )
        XCTAssertEqual(
            effect(SharedSDK.ItemEffectOpenPage(pageId: "r", title: "Cottage")),
            .openPage(pageId: "r", title: "Cottage")
        )
        XCTAssertEqual(effect(SharedSDK.ItemEffectClose.shared), .close)
    }
}

// MARK: - Helpers
private extension SharedItemMappingTests {

    func statusField() -> SharedSDK.FieldView {
        let option = SharedSDK.OptionView(key: "done", label: "Done", color: nil, icon: nil)
        return SharedSDK.FieldView(
            propertyKey: "status",
            name: "Status",
            kind: .select,
            content: SharedSDK.FieldContentChoices(options: [option]),
            options: [option],
            editable: false,
            origin: nil
        )
    }

    func fullState(
        inSpace: Bool = false,
        ownsSpace: Bool = false,
        readOnly: Bool = false,
        attribution: SharedSDK.Attribution? = nil,
        working: Bool = false,
        personalLinks: [SharedSDK.PersonalLinkGroup] = [],
        unavailableProjects: [String] = [],
        calendarLock: SharedSDK.EventLock? = nil,
        returnedPages: [SharedSDK.ReturnedPage] = [],
        own: [SharedSDK.TargetView] = [],
        sharedRecord: SharedSDK.SharedRecord? = nil,
        bring: SharedSDK.BringQuestion? = nil,
        question: SharedSDK.RecordTakeOut? = nil,
        refusal: SharedSDK.LockRefusal? = nil,
        changesMarked: Bool = false
    ) -> SharedSDK.ItemState {
        SharedSDK.ItemState(
            phase: .content,
            failure: nil,
            header: SharedSDK.ItemHeader(
                itemId: "p1",
                databaseId: "db",
                databaseKey: "projects",
                databaseName: "Projects",
                icon: "folder",
                color: "#AF52DE",
                title: "Alldots", readOnly: false, isShared: false
            ),
            fields: [statusField()],
            related: [
                SharedSDK.RelatedView(
                    databaseId: "f", databaseKey: "files", name: "Files", icon: "doc", color: nil, count: 3,
                    projectMail: nil
                )
            ],
            page: SharedSDK.PageView(status: .ready, markdown: "# Notes", failure: nil, version: ""),
            preview: SharedSDK.PreviewView(
                blobId: "b",
                filename: "a.pdf",
                mimeType: "application/pdf",
                status: .ready,
                base64: "AQ==",
                failure: nil
            ),
            picker: SharedSDK.PickerView(
                propertyKey: "company",
                name: "Company",
                loading: false,
                failure: SharedSDK.Failed(kind: nil),
                candidates: pickerCandidates(), own: own
            ),
            deletion: SharedSDK.DeletionView(loading: false, failure: nil, impact: impact(), deleting: true),
            project: nil,
            saving: true,
            writeFailure: SharedSDK.ItemWriteFailure(propertyKey: "status", kind: .rejected),
            choiceFailure: SharedSDK.ItemWriteFailure(propertyKey: "tags", kind: .unavailable),
            deleted: true,
            swatches: [SharedSDK.CalendarSwatch(key: "green", hex: "#34C759")],
            inSpace: inSpace,
            ownsSpace: ownsSpace,
            readOnly: readOnly,
            attribution: attribution,
            picture: SharedSDK.ItemPicture(propertyKey: "cover", blobId: "b1"),
            move: SharedSDK.ItemMoveView(
                offer: nil, working: working, preparing: false, refusal: nil, failure: nil, events: []
            ),
            calendarLock: calendarLock, personalLinks: personalLinks, unavailableProjects: unavailableProjects,
            sharedRecord: sharedRecord, bring: bring, question: question, refusal: refusal,
            returnedPages: returnedPages, changesMarked: changesMarked
        )
    }

    @MainActor
    func testWhetherThePageShowsAReplysChangesIsCarriedOver() {
        for marked in [false, true] {
            XCTAssertEqual(SharedItemScreenModel.state(fullState(changesMarked: marked)).changesMarked, marked)
        }
    }

    /// A company, and a project that lies under another with the names above it.
    func pickerCandidates() -> [SharedSDK.TargetView] {
        [
            SharedSDK.TargetView(id: "a1", databaseKey: "companies", title: "Work", color: nil, path: [],
                spaceId: nil, isShared: false),
            SharedSDK.TargetView(
                id: "p2",
                databaseKey: "projects",
                title: "Child project",
                color: "#007AFF",
                path: ["Parent project", "Child project"], spaceId: nil, isShared: false
            )
        ]
    }

    func impact() -> SharedSDK.ImpactView {
        SharedSDK.ImpactView(
            related: [SharedSDK.ImpactEntry(databaseKey: "files", count: 3)],
            nestedItems: 2,
            nestedPages: 1,
            takenOverValues: 4,
            seriesInstances: 5,
            attachments: 6,
            hostEvents: 7,
            subprojects: 2
        )
    }
}

// MARK: - Shared projects
extension SharedItemMappingTests {

    @MainActor
    func testItemMapsTheSharedProjectsMissingFromItsRelatedCollections() {
        let state = SharedItemScreenModel.state(fullState(unavailableProjects: ["Garden"]))
        XCTAssertEqual(state.unavailableProjects, ["Garden"])
    }

    @MainActor
    func testItemMapsTheMoveAndThePersonalLinks() {
        let group = SharedSDK.PersonalLinkGroup(
            databaseId: "d", databaseKey: "events", databaseName: "Events", count: 1,
            items: [SharedSDK.PersonalLinkItem(id: "e", title: "Dentist")]
        )

        let state = SharedItemScreenModel.state(fullState(working: true, personalLinks: [group]))

        XCTAssertTrue(state.move.working)
        XCTAssertEqual(state.personalLinks.map(\.items), [[PersonalLinkItem(id: "e", title: "Dentist")]])
    }
}
