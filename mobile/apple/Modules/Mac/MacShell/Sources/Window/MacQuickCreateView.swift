import MacKit
import SwiftUI

/// The content of the quick create panel, which the area that owns the thing gives.
struct MacQuickCreateView: View {

    let what: MacQuickCreate
    let pages: MacPageFactory

    var body: some View {
        if let content = pages.quickCreate(what) {
            // Keeps the fields and the buttons out of the panel's round corners.
            content.padding(MacMetrics.Spacing.small)
        } else {
            MacStatusView(.empty(title: Text("create.pending", bundle: .module), symbol: "plus")).frame(height: 160)
        }
    }
}
