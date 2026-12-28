import CoreKit
import MacKit
import SwiftUI

/// A page of Semp that could not be read, in Semp's words.
struct SempFailureView: View {

    // MARK: - Dependencies
    let failure: FailureKind?
    let retry: @MainActor () -> Void

    // MARK: - Body
    var body: some View {
        MacStatusView(.empty(
            title: Text(verbatim: FailureKind.sempMessage(for: failure)),
            symbol: "exclamationmark.triangle",
            action: MacStatusView.Action(Text("semp.action.retry", bundle: .module), run: retry)
        ))
    }
}
