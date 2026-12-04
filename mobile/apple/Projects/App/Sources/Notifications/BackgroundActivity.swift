import Foundation

/// Asks the system to keep the process running while a piece of work finishes, as far as it allows: an App Intent
/// answers and the system may suspend the app at once, so work it started (a reconcile of the notification centre)
/// would wait for the app's next run. The system ends the extra time when it needs to; the work then goes on at the
/// app's next run. macOS does not suspend an app after an intent, so there it asks for nothing.
enum BackgroundActivity {

    /// Keeps the process running until `work` ends or the system takes the time back. It returns at once.
    static func keepRunning(until work: Task<Bool, Never>, reason: String) {
        #if os(iOS)
        let finished = DispatchSemaphore(value: 0)
        Task.detached {
            _ = await work.value
            finished.signal()
        }
        ProcessInfo.processInfo.performExpiringActivity(withReason: reason) { expired in
            // Called once with false, where waiting holds the time, and again with true when the system takes it
            // back, which releases the first call.
            if expired {
                finished.signal()
            } else {
                finished.wait()
            }
        }
        #endif
    }
}
