import CoreKit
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
    public static let sempTarget = UTType(exportedAs: "cz.alldots.semp-target")
}

// MARK: - Drag
extension View {

    /// Lets the person drag this view, the row or the block of `target`, onto Semp. For a row that is dragged for
    /// another purpose too, add a `MacSempDrag` to that drag's own item instead.
    public func sempDraggable(_ target: SempTarget) -> some View {
        draggable(MacSempDrag(target: target))
    }
}
