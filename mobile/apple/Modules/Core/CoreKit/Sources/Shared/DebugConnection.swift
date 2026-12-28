import Foundation
@preconcurrency internal import SharedSDK

#if DEBUG

/// The switch that makes the app behave as if it had no connection, for measuring and testing what the screens do
/// from what the device keeps. While it is on, no request reaches a server. Debug builds only.
public enum DebugConnection {

    /// The launch argument (`-AlldotsDebugOffline YES`) that switches it on from the start of the process.
    public static let launchArgument = "AlldotsDebugOffline"

    /// Whether the app currently behaves as if it had no connection.
    public static var isOffline: Bool {
        get { DebugNetwork.shared.blocked }
        set { DebugNetwork.shared.blocked = newValue }
    }

    /// Reads the launch argument; call it once before the first request goes out.
    public static func applyLaunchArgument() {
        if UserDefaults.standard.bool(forKey: launchArgument) { isOffline = true }
    }
}
#endif
