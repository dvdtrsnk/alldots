@preconcurrency internal import SharedSDK

/// The Kotlin `SyncSDK.goneSpaces`, `movedItems` and `goneItems` flows, `goneProjectName` and `keepsNamesOf` as a
/// `LostSpacesModel`.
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

    func goneItems() -> AsyncStream<SpaceItem> {
        // Every gone item matters, since each is a name to drop.
        relay(sdk.sync.goneItems, buffering: .unbounded) { Self.value($0) }
    }

    func keepsNames(of items: Set<SpaceItem>) {
        sdk.sync.keepsNamesOf(items: items.map { SharedSDK.SpaceItemRef(spaceId: $0.spaceId, itemId: $0.itemId) })
    }

    // MARK: - Mapping
    static func value(_ item: SharedSDK.SpaceItemRef) -> SpaceItem {
        SpaceItem(spaceId: item.spaceId, itemId: item.itemId)
    }

    static func value(_ event: SharedSDK.MovedItemEvent) -> MovedItem {
        MovedItem(itemId: event.itemId, from: event.from, to: event.to, everything: event.everything)
    }
}
