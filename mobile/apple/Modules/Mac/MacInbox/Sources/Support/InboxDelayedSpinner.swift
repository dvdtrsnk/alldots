import SwiftUI

/// A spinner for something that is usually over before it would be seen.
struct InboxDelayedSpinner: View {

    @State private var isShown = false

    var body: some View {
        ProgressView()
            .controlSize(.mini)
            .opacity(isShown ? 1 : 0)
            .task {
                guard (try? await Task.sleep(for: .milliseconds(500))) != nil else { return }
                isShown = true
            }
    }
}
