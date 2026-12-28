import XCTest

@testable import SharingFeature

/// A router that records what it was asked to open and close.
@MainActor
final class SharingRouterSpy: SharingRouting {

    // MARK: - Properties
    private(set) var opened: [[String]] = []
    private(set) var closed = 0
    /// The events opened, each with the space it was opened in.
    private(set) var events: [[String?]] = []
    private(set) var abandoned = 0
    /// How many waits for an abandoned deletion returned.
    private(set) var ended = 0

    // MARK: - Protocol conformance
    func openProject(projectId: String, spaceId: String, name: String) {
        opened.append([projectId, spaceId, name])
    }

    func openEvent(itemId: String, spaceId: String?) {
        events.append([itemId, spaceId])
    }

    var draft: SharingDraft?

    func keepDraft(_ draft: SharingDraft) {
        self.draft = draft
    }

    func takeDraft() -> SharingDraft? {
        defer { draft = nil }
        return draft
    }

    func closeProject() {
        closed += 1
    }

    func closeAbandonedProject() {
        abandoned += 1
    }

    func awaitAbandonedDeletion(_ wait: @escaping @MainActor () async -> Void) {
        Task {
            await wait()
            ended += 1
        }
    }
}

// MARK: - Waiting
extension XCTestCase {

    /// Returns once `condition` holds, or after five seconds; the caller asserts the condition afterwards.
    @MainActor
    func eventually(timeout: Duration = .seconds(5), _ condition: @MainActor () -> Bool) async throws {
        let deadline = ContinuousClock.now + timeout
        while !condition(), ContinuousClock.now < deadline { try await Task.sleep(for: .milliseconds(10)) }
    }
}

// MARK: - Bundles
extension XCTestCase {

    /// The texts of the module in `language`.
    func bundle(_ language: String) throws -> Bundle {
        let path = try XCTUnwrap(Bundle.module.path(forResource: language, ofType: "lproj"), language)
        return try XCTUnwrap(Bundle(path: path), language)
    }
}
