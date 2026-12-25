@preconcurrency internal import SharedSDK

/// The Kotlin `SyncSDK.goneSpaces` and `SyncSDK.movedItems` flows as a `LostSpacesModel`.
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

    func moved() -> AsyncStream<MovedItem> {
        // Every move matters, so this relay drops nothing. The SDK's own flow keeps the newest 64 that nobody has
        // taken yet.
        relay(sdk.sync.movedItems, buffering: .unbounded) { Self.value($0) }
    }

    // MARK: - Mapping
    static func value(_ event: SharedSDK.MovedItemEvent) -> MovedItem {
        MovedItem(itemId: event.itemId, from: event.from, to: event.to, everything: event.everything)
    }
}
