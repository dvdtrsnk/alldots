import CoreKit
import SwiftUI

/// Which parts of the day view show. They are set only for the moment a change of zoom pictures the day in parts.
@MainActor
@Observable
final class CalendarDayParts {

    /// The header hidden: the day's timeline and the glass behind the header.
    var hidesHeader = false
    /// The glass behind the header hidden, so the timeline can be pictured on its own.
    var hidesBackdrop = false
    /// Only the header: its strip, date and all-day row, without the glass and the timeline.
    var showsOnlyHeader = false
    /// Only the glass behind the header, without the header and the timeline.
    var showsOnlyBackdrop = false
}

// MARK: - Environment
extension EnvironmentValues {

    /// Which parts of the day view show; all of them unless a change of zoom is picturing the day.
    @Entry var calendarDayParts: CalendarDayParts?
}

/// Hides a part of the day view while a change of zoom pictures the others. Only this modifier reads the parts, so
/// showing and hiding them draws the day again without evaluating it again.
struct CalendarDayPart: ViewModifier {

    enum Role {
        case timeline
        case backdrop
        case header
    }

    let role: Role
    @Environment(\.calendarDayParts)
    private var parts

    func body(content: Content) -> some View {
        let isHidden = switch role {
        case .timeline: parts?.showsOnlyHeader == true || parts?.showsOnlyBackdrop == true
        case .backdrop: parts?.showsOnlyHeader == true || parts?.hidesBackdrop == true
        case .header: parts?.hidesHeader == true || parts?.showsOnlyBackdrop == true
        }
        content.opacity(isHidden ? 0 : 1)
    }
}

#if os(iOS)

/// The UIKit views the calendar's zooms are shown in on iOS, one for each mounted zoom, and the view the pictures of a
/// change of zoom move in. SwiftUI animates a view from the main thread, frame by frame; Core Animation moves a layer
/// on its own, so a change of zoom stays smooth while the views it brings in are still being laid out. SwiftUI gives
/// a view no layer of its own, which is why each zoom is hosted in a UIKit view.
@MainActor
final class CalendarLayerViews {

    // MARK: - Properties
    fileprivate(set) var hosts: [CalendarZoom: UIView] = [:]
    /// Where the pictures of a change move, laid over the zooms' views, as large as the zoom space.
    fileprivate(set) weak var canvas: UIView?
    /// Which parts of the day show, so the day can be pictured without its header and the header on its own.
    let dayParts = CalendarDayParts()
}

/// Hosts the view of one zoom in a UIKit view of its own, as large as the zoom space, its content laid out in the safe
/// area the zoom space has (`insets`, which the bars leave), as SwiftUI would lay it out there.
struct CalendarLayerHost<Content: View>: UIViewControllerRepresentable {

    // MARK: - Dependencies
    let zoom: CalendarZoom
    let views: CalendarLayerViews
    let insets: EdgeInsets
    let content: Content

    // MARK: - UIViewControllerRepresentable
    func makeCoordinator() -> Coordinator { Coordinator(zoom: zoom, views: views) }

    func makeUIViewController(context: Context) -> UIHostingController<Hosted> {
        let host = UIHostingController(rootView: Hosted(insets: insets, content: content))
        host.safeAreaRegions = []
        host.sizingOptions = []
        host.view.backgroundColor = .clear
        views.hosts[zoom] = host.view
        return host
    }

    func updateUIViewController(_ host: UIHostingController<Hosted>, context: Context) {
        host.rootView = Hosted(insets: insets, content: content)
        views.hosts[zoom] = host.view
    }

    static func dismantleUIViewController(_ host: UIHostingController<Hosted>, coordinator: Coordinator) {
        if coordinator.views.hosts[coordinator.zoom] === host.view {
            coordinator.views.hosts[coordinator.zoom] = nil
        }
    }

    // MARK: - Types
    /// The hosted view, in the place of the zoom: the safe area the bars leave around it, as SwiftUI gave it.
    struct Hosted: View {

        let insets: EdgeInsets
        let content: Content

        var body: some View {
            content.safeAreaPadding(insets)
        }
    }

    @MainActor
    final class Coordinator {

        let zoom: CalendarZoom
        let views: CalendarLayerViews

        init(zoom: CalendarZoom, views: CalendarLayerViews) {
            self.zoom = zoom
            self.views = views
        }
    }
}

/// The view the pictures of a change of zoom move in, over the zooms' views and as large as the zoom space; it takes
/// no touches.
struct CalendarZoomCanvas: UIViewRepresentable {

    let views: CalendarLayerViews

    func makeUIView(context: Context) -> UIView {
        let canvas = UIView()
        canvas.isUserInteractionEnabled = false
        canvas.backgroundColor = .clear
        views.canvas = canvas
        return canvas
    }

    func updateUIView(_ canvas: UIView, context: Context) {
        views.canvas = canvas
    }
}
#endif
