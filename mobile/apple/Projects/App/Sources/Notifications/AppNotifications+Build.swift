import CoreKit
import Foundation

// MARK: - Build
extension AppNotifications {

    /// The notifications of the process over the shared layer, which serves as the notification service and as the
    /// sleep and task alarm services, and over the system's notification center.
    convenience init(shared: SharedDeviceNotifications) {
        self.init(
            service: shared,
            alarms: shared,
            taskAlarms: shared,
            preferences: shared,
            center: SystemNotificationCenter(),
            environment: AppNotifications.buildEnvironment(),
            deviceServices: shared.deviceServices
        )
    }

    /// Debug builds get their tokens from the APNs sandbox, Release builds from production, as the build's Info.plist
    /// says under `AlldotsApnsEnvironment`.
    nonisolated static func buildEnvironment(bundle: Bundle = .main) -> PushEnvironment {
        let value = bundle.object(forInfoDictionaryKey: "AlldotsApnsEnvironment") as? String
        return value.flatMap(PushEnvironment.init(rawValue:)) ?? .production
    }
}
