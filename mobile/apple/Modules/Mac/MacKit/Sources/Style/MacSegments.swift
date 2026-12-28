import DesignSystem
import SwiftUI

// MARK: - Segments
extension View {

    /// The tabs of a page, or a choice of a view beside other controls of a bar: the system's segmented control, as
    /// high as they are. `size` is `.regular` where the words need the room. An identifier on the text of a choice
    /// stays on its segment. It is as wide as its words, or as its place where it `fills` it. A click on the selected
    /// segment sets the selection again.
    public func macSegments(_ size: ControlSize = .large, fills: Bool = false) -> some View {
        pickerStyle(.segmented)
            .labelsHidden()
            .controlSize(size)
            .buttonSizing(fills ? .flexible : .automatic)
            .tint(Theme.Colors.appAccent)
            .fixedSize(horizontal: !fills, vertical: true)
    }
}
