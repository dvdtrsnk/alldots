import SharedSDK

@testable import CoreKit

/// The real screen models over a session kept in memory: a test starts signed out whatever session a build of the app
/// stored in the Keychain of the same simulator.
@MainActor
func isolatedFactory() -> SharedScreenModelFactory {
    SharedScreenModelFactory(
        sessionStore: .memory,
        deviceServices: SharedDeviceNotifications(sessionStore: .memory).deviceServices
    )
}

/// The Kotlin SDK of a window somebody is signed in on, at a server that does not answer.
@MainActor
func signedInHome() -> SharedSDK.HomeSDK {
    let storage = SharedSDK.InMemorySessionStorage()
    storage.save(session: SharedSDK.StoredSession(serverUrl: "http://127.0.0.1:9", token: "tok"))
    return SharedSDK.HomeSDK(
        sessionStorage: storage,
        device: DeviceIdentity.current(),
        microphone: SharedSDK.Microphone(device: SharedSDK.UnavailableAudioRecorder()),
        player: SharedSDK.UnavailableAudioPlayer(),
        pushSubscriptions: SharedSDK.InMemoryPushSubscriptionStorage(),
        cacheDirectory: nil,
        dataDirectory: nil,
        wake: nil,
        sleepAlarms: nil,
        debugAlarms: nil,
        serverEnvironments: SharedSDK.InMemoryServerEnvironmentStorage(),
        previewServerUrl: nil,
        endsRefusedSession: true
    )
}
