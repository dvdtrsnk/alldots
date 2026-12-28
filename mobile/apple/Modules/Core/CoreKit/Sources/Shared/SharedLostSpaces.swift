@preconcurrency internal import SharedSDK

/// The Kotlin `SyncSDK.goneSpaces` and `SyncSDK.movedItems` flows and `SyncSDK.goneProjectName` as a `LostSpacesModel`.
@MainActor
final class SharedLostSpaces: LostSpacesModel {

    // MARK: - Dependencies
    private let sdk: SharedSDK.HomeSDK

    // MARK: - Init
    init(_ sdk: SharedSDK.HomeSDK) {
        self.sdk = sdk
    }

    // MARK: - LostSpacesModel
    func ids() -> AsyncStream<String> {
        // Every lost space matters, so nothing is dropped while the observer is busy.
        relay(sdk.sync.goneSpaces, buffering: .unbounded) { $0 }
    }

    func projectName(of spaceId: String) -> String? {
        sdk.sync.goneProjectName(spaceId: spaceId)
    }

    func moved() -> AsyncStream<MovedItem> {
        // Every move matters, so this relay drops nothing it has taken. A move learned before the relay subscribes is
        // not replayed: the SDK tells it again only when a read is told of it. Its flow keeps the newest 64 that nobody
        // has taken yet.
        relay(sdk.sync.movedItems, buffering: .unbounded) { Self.value($0) }
    }

    // MARK: - Mapping
    static func value(_ event: SharedSDK.MovedItemEvent) -> MovedItem {
        MovedItem(itemId: event.itemId, from: event.from, to: event.to, everything: event.everything)
    }
}
