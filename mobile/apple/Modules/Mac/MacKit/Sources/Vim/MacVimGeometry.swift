import AppKit

// MARK: - Center
extension NSRect {

    var center: NSPoint { NSPoint(x: midX, y: midY) }
    var area: CGFloat { width * height }
}

// MARK: - Distance
extension NSPoint {

    func distance(to other: NSPoint) -> CGFloat { hypot(x - other.x, y - other.y) }
}
