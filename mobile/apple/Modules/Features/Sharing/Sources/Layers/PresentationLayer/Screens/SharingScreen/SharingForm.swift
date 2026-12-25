import DesignSystem
import SwiftUI

/// A form of the sharing sheet: grouped, with room under its last row for the Semp bubble that floats over the sheet.
struct SharingForm<Content: View>: View {

    // MARK: - Dependencies
    let isWorking: Bool
    @ViewBuilder let content: Content

    // MARK: - Body
    var body: some View {
        Form { content }
            .formStyle(.grouped)
            .clearsFloatingControls()
            .disabled(isWorking)
    }
}
