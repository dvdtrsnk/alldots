@preconcurrency internal import SharedSDK

/// The Kotlin `HomeSDK.lostSpaces` flow as a `LostSpacesModel`.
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
        relay(sdk.lostSpaces, buffering: .unbounded) { $0 }
    }
}
