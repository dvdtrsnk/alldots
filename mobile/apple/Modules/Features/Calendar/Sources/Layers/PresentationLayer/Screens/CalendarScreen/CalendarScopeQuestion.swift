import CoreKit
import SwiftUI

/// Asks, in the middle of the screen as the system Calendar does, whether a dropped move of a repeating event is for
/// this event only or for the later ones too; Cancel puts the event back where it was.
struct CalendarScopeQuestion: ViewModifier {

    // MARK: - Dependencies
    let state: CalendarState
    let viewModel: CalendarViewModel

    // MARK: - Body
    func body(content: Content) -> some View {
        content.alert(
            Text("calendar.scope.title", bundle: .module),
            // Each of its buttons answers the shared ViewModel, which then stops asking.
            isPresented: Binding(get: { state.askingScope != nil }, set: { _ in }),
            actions: {
                Button { viewModel.gesture(.applyScope(.thisEvent)) } label: {
                    Text("calendar.scope.thisEvent", bundle: .module)
                }
                Button { viewModel.gesture(.applyScope(.futureEvents)) } label: {
                    Text("calendar.scope.futureEvents", bundle: .module)
                }
                Button(role: .cancel) { viewModel.gesture(.cancelScope) } label: {
                    Text("calendar.scope.cancel", bundle: .module)
                }
            },
            message: { Text("calendar.scope.message", bundle: .module) }
        )
    }
}
