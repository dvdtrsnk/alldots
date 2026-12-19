@preconcurrency internal import SharedSDK

// MARK: - App blocking
extension SharedScreenModelFactory {

    public func makeAppBlockingSettings() -> any AppBlockingSettingsScreenModel {
        SharedAppBlockingSettingsScreenModel(sdk.appBlocking.settingsViewModel())
    }
}
