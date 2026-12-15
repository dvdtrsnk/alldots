import SwiftUI

/// Shares the switch's frame with its confirmation card when motion is enabled.
struct ModuleConfirmationGeometry: ViewModifier {

    let id: String
    let namespace: Namespace.ID?

    func body(content: Content) -> some View {
        if let namespace {
            content.matchedGeometryEffect(id: id, in: namespace)
        } else {
            content
        }
    }
}
