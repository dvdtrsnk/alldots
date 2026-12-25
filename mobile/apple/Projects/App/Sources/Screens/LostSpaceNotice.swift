import SwiftUI

/// Tells the person that the project they were looking at is no longer available, after its screens were closed.
struct LostSpaceNotice: ViewModifier {

    // MARK: - Dependencies
    @ObservedObject var presentation: LostSpacePresentation

    // MARK: - Body
    func body(content: Content) -> some View {
        content.alert(sentence, isPresented: $presentation.isShown) {
            Button(role: .cancel) {} label: { Text("project.lost.done") }
        }
    }

    private var sentence: Text {
        guard let name = presentation.projectName else { return Text("project.lost.unnamed") }
        return Text("project.lost \(name)")
    }
}
