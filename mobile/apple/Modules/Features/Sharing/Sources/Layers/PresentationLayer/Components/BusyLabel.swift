import SwiftUI

/// The label of a button, or the progress of its request in its place.
struct BusyLabel: View {

    // MARK: - Dependencies
    let title: Text
    let isBusy: Bool

    // MARK: - Body
    var body: some View {
        if isBusy {
            ProgressView()
        } else {
            title
        }
    }
}
