import CoreKit
import DesignSystem
import SwiftUI
import UniformTypeIdentifiers

/// An object of the app on its way to Semp: a task, a message or a project dragged from a page onto the Semp panel.
/// Another app takes its title as text.
public struct MacSempDrag: Codable, Transferable, Sendable {

    // MARK: - Properties
    public let target: SempTarget

    // MARK: - Init
    public init(target: SempTarget) {
        self.target = target
    }

    // MARK: - Transferable
    public static var transferRepresentation: some TransferRepresentation {
        CodableRepresentation(contentType: .sempTarget)
        ProxyRepresentation(exporting: \.target.title)
    }
}

// MARK: - Type
extension UTType {

    /// Declared in the Info.plist of the Mac app.
    public static let sempTarget = UTType(exportedAs: "app.alldots.semp-target")
}

// MARK: - Drag
extension View {

    /// Lets the person drag this view, the row or the block of `target`, onto Semp. For a row that is dragged for
    /// another purpose too, add a `MacSempDrag` to that drag's own item instead.
    public func sempDraggable(_ target: SempTarget) -> some View {
        draggable(MacSempDrag(target: target))
    }
}

// MARK: - Drop
extension View {

    /// Makes a button or a row of Semp take the objects dropped on it into the next message.
    public func sempDropTarget(_ take: @escaping @MainActor ([SempTarget]) -> Void) -> some View {
        modifier(SempDropTarget(take: take))
    }
}

private struct SempDropTarget: ViewModifier {

    let take: @MainActor ([SempTarget]) -> Void
    @State private var isTargeted = false

    func body(content: Content) -> some View {
        content
            .background(
                Theme.Colors.appAccent.opacity(isTargeted ? 0.22 : 0), in: .rect(cornerRadius: MacMetrics.Radius.small)
            )
            .overlay {
                RoundedRectangle(cornerRadius: MacMetrics.Radius.small)
                    .strokeBorder(Theme.Colors.appAccent, lineWidth: isTargeted ? 1.5 : 0)
                    .allowsHitTesting(false)
            }
            .dropDestination(for: MacSempDrag.self) { drags, _ in
                take(drags.map(\.target))
                return !drags.isEmpty
            } isTargeted: { isTargeted = $0 }
    }
}
