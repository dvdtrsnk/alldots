import AppKit

/// A drag of the text selected in `view`, let go at `location` of its window while its source allows `mask`.
@MainActor
final class ScriptedDrag: NSObject, @MainActor NSDraggingInfo {

    // MARK: - Properties
    private let view: NSTextView
    let draggingSourceOperationMask: NSDragOperation
    let draggingLocation: NSPoint
    let draggingPasteboard = NSPasteboard.withUniqueName()

    var draggingDestinationWindow: NSWindow? { view.window }
    var draggedImageLocation: NSPoint { draggingLocation }
    var draggedImage: NSImage? { nil }
    var draggingSource: Any? { view }
    var draggingSequenceNumber: Int { 1 }
    var draggingFormation = NSDraggingFormation.default
    var animatesToDestination = false
    var numberOfValidItemsForDrop = 1
    var springLoadingHighlight: NSSpringLoadingHighlight { .none }

    // MARK: - Init
    init(_ view: NSTextView, _ mask: NSDragOperation, at location: NSPoint) {
        self.view = view
        draggingSourceOperationMask = mask
        draggingLocation = location
    }

    // MARK: - NSDraggingInfo
    func slideDraggedImage(to screenPoint: NSPoint) {}

    func enumerateDraggingItems(
        options: NSDraggingItemEnumerationOptions,
        for view: NSView?,
        classes: [AnyClass],
        searchOptions: [NSPasteboard.ReadingOptionKey: Any],
        using block: (NSDraggingItem, Int, UnsafeMutablePointer<ObjCBool>) -> Void
    ) {}

    func resetSpringLoading() {}
}
