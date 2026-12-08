import SwiftUI

// MARK: - Environment
extension EnvironmentValues {

    /// The namespace in which a task or an event drawn on a screen and the sheet of its details find each other, so
    /// that the sheet grows out of the item and shrinks back into it. A scene sets it once for all of its screens and
    /// sheets; `nil` leaves sheets to their standard presentation.
    @Entry public var itemZoomNamespace: Namespace.ID?
}

// MARK: - Zoom
extension View {

    /// Makes the view the item `id` a details sheet grows out of and shrinks back into, on iOS, where the zoom
    /// transition exists; `nil` makes it none. The picture keeps the item's rounded corners.
    public func itemZoomSource(_ id: String?, cornerRadius: CGFloat) -> some View {
        modifier(ItemZoomSource(id: id, cornerRadius: cornerRadius))
    }

    /// Presents the view, the root of a sheet, by growing it out of the item `id` drawn with `itemZoomSource`, on iOS;
    /// `nil` keeps the sheet's standard presentation.
    public func itemZoomDestination(_ id: String?) -> some View {
        modifier(ItemZoomDestination(id: id))
    }
}

private struct ItemZoomSource: ViewModifier {

    let id: String?
    let cornerRadius: CGFloat
    @Environment(\.itemZoomNamespace)
    private var namespace

    func body(content: Content) -> some View {
        #if os(iOS)
        if let namespace, let id {
            content.matchedTransitionSource(id: id, in: namespace) { source in
                source.clipShape(RoundedRectangle(cornerRadius: cornerRadius))
            }
        } else {
            content
        }
        #else
        content
        #endif
    }
}

private struct ItemZoomDestination: ViewModifier {

    let id: String?
    @Environment(\.itemZoomNamespace)
    private var namespace

    func body(content: Content) -> some View {
        #if os(iOS)
        if let namespace, let id {
            content.navigationTransition(.zoom(sourceID: id, in: namespace))
        } else {
            content
        }
        #else
        content
        #endif
    }
}

// MARK: - Ids
/// The ids of items a sheet grows out of that are not an item of the data: what a screen draws of other things.
public enum ItemZoomID {

    /// The band of the night of the evening `night` (`YYYY-MM-DD`) on the day view, and the sleep sheet of that night.
    public static func sleep(night: String) -> String {
        "sleep-\(night)"
    }
}
