import SharedSDK
import XCTest

@testable import CoreKit

/// The Kotlin overview and search states the mapping tests map, and the tests of search results from a shared project.
extension OverviewMappingTests {

    @MainActor
    func testSearchMapsTheSpaceAResultIsInAndTheSpacesThatDidNotAnswer() throws {
        let result = SharedSDK.SearchResultItem(
            key: "s1:t1",
            itemId: "t1",
            threadId: nil,
            databaseKey: "tasks",
            title: "Invoice",
            subtitle: [],
            snippet: nil,
            journalType: nil,
            journalPeriod: nil,
            spaceId: "s1",
            spaceName: "Family", isShared: true
        )
        let state = SharedSearchScreenModel.state(
            searchState(
                .results,
                groups: [SharedSDK.SearchGroupItem(type: .task, total: 1, results: [result])],
                unavailableSpaces: ["Team"]
            )
        )
        let mapped = try XCTUnwrap(state.groups.first?.results.first)
        XCTAssertEqual(mapped.spaceId, "s1")
        XCTAssertEqual(mapped.spaceName, "Family")
        XCTAssertTrue(mapped.isShared)
        XCTAssertEqual(state.unavailableSpaces, ["Team"])
        XCTAssertEqual(SharedSearchScreenModel.state(searchState(.recents)).unavailableSpaces, [])
    }

    func overviewState(
        _ phase: SharedSDK.OverviewPhase,
        failure: SharedSDK.FailureKind? = nil,
        refreshing: Bool = false,
        accountName: String? = nil,
        projects: [SharedSDK.OverviewProjectItem] = [],
        collections: [SharedSDK.OverviewCollectionItem] = [],
        transcriptsEnabled: Bool = false,
        financeEnabled: Bool = false,
        habitsEnabled: Bool = false,
        appBlockingEnabled: Bool = false,
        unavailableProjects: [String] = []
    ) -> SharedSDK.OverviewState {
        SharedSDK.OverviewState(
            phase: phase,
            failure: failure,
            refreshing: refreshing,
            accountEmail: "a@b.cz",
            accountName: accountName,
            inboxPending: 9,
            mailUnread: 5,
            problemCount: 2,
            habitCount: 3,
            habitsScheduledToday: 2,
            habitsDoneToday: 1,
            projects: projects,
            collections: collections,
            transcriptsEnabled: transcriptsEnabled,
            financeEnabled: financeEnabled,
            habitsEnabled: habitsEnabled,
            appBlockingEnabled: appBlockingEnabled,
            unavailableProjects: unavailableProjects
        )
    }

    func searchState(
        _ phase: SharedSDK.SearchPhase,
        failure: SharedSDK.FailureKind? = nil,
        scope: SharedSDK.SearchGroupType? = nil,
        recents: [String] = [],
        groups: [SharedSDK.SearchGroupItem] = [],
        unavailableSpaces: [String] = []
    ) -> SharedSDK.SearchState {
        SharedSDK.SearchState(
            phase: phase,
            failure: failure,
            scope: scope,
            recents: recents,
            groups: groups,
            unavailableSpaces: unavailableSpaces
        )
    }
}
