import SwiftUI

/// Tells the person that the space they were looking at is no longer available, after its screens were closed.
struct LostSpaceNotice: ViewModifier {

    // MARK: - Dependencies
    @ObservedObject var presentation: LostSpacePresentation

    // MARK: - Body
    func body(content: Content) -> some View {
        content.alert(Text("space.lost.title"), isPresented: $presentation.isShown) {
            Button(role: .cancel) {} label: { Text("space.lost.done") }
        }
    }
}
