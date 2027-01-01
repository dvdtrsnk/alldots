import SwiftUI

/// Tells the person, once, that a preview build went back to development because its preview backend did not answer, so
/// that the data on screen is not taken for the preview's.
struct PreviewFallbackNotice: ViewModifier {

    // MARK: - Dependencies
    @ObservedObject var support: PreviewSupport

    // MARK: - Body
    func body(content: Content) -> some View {
        content.alert(
            Text("preview.fallback.title"),
            isPresented: $support.showsFallbackNotice
        ) {
            Button { support.showsFallbackNotice = false } label: { Text("preview.fallback.done") }
        } message: {
            Text("preview.fallback.message")
        }
    }
}
