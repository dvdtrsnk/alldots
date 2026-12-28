import CoreKit

extension AppModulesSettingsState {

    /// Whether the App blocking app module is on, which is when its settings are offered. The list is the one the
    /// switches show, so the entry leaves with the switch.
    var appBlockingEnabled: Bool {
        modules.contains { $0.key == .appBlocking && $0.enabled }
    }
}
