@preconcurrency internal import SharedSDK

/// The state of the device that no window owns: the wake missions, the sleep alarm sync, the debug alarms and the owner
/// of the microphone of the process. Two windows each holding their own would schedule every alarm twice, ring two
/// guards and take the microphone from each other, so the process's owner of notifications creates one and hands it to
/// every scene's screen model factory. Nothing reaches it any other way, and no factory creates one itself.
@MainActor
public final class DeviceServices {

    // MARK: - Dependencies
    let wake: SharedSDK.WakeMissions
    let sleepAlarms: SharedSDK.SleepAlarmSync
    let debugAlarms: SharedSDK.DebugAlarms
    let microphone: SharedSDK.Microphone

    // MARK: - Init
    init(
        wake: SharedSDK.WakeMissions,
        sleepAlarms: SharedSDK.SleepAlarmSync,
        debugAlarms: SharedSDK.DebugAlarms,
        microphone: SharedSDK.Microphone
    ) {
        self.wake = wake
        self.sleepAlarms = sleepAlarms
        self.debugAlarms = debugAlarms
        self.microphone = microphone
    }
}
