import CoreKit

/// Which views of the calendar are mounted while it changes zoom, and which of them show.
///
/// A view that comes in is mounted first, hidden, without an animation, so its first layout is done before any motion
/// starts; only then is it revealed, in an animation that moves nothing but the views' own look. A view that goes out
/// is parked once the last animation has finished, so a change back to it finds it laid out. Each view keeps its place
/// in the hierarchy (and so its scroll) from the moment it is mounted, whichever role it has.
struct CalendarZoomStage: Equatable {

    // MARK: - Types
    /// One mounted view of the calendar.
    struct Layer: Equatable {

        /// `pending`: mounted and hidden, not shown yet. `shown`: shown, or coming in. `leaving`: going out.
        enum Phase: Equatable {
            case pending
            case shown
            case leaving
            /// Mounted and laid out ahead, unseen, for the next change that brings it in.
            case parked
        }

        let zoom: CalendarZoom
        var phase: Phase
        /// How the view looks while it is not shown, which it animates from and to.
        var hidden: CalendarZoomEffect
        /// Later views lie above earlier ones.
        var order: Int
        let visibility = CalendarLayerVisibility()

        /// A view that is shown and not changing, which a calendar that has not started a change yet is made of.
        static func resting(_ zoom: CalendarZoom) -> Self {
            Self(zoom: zoom, phase: .shown, hidden: CalendarZoomEffect(), order: 0)
        }
    }

    /// Whether a view that is to come in needs a moment to be laid out before it is revealed.
    enum Mounting: Equatable {
        case needsWarmUp
        case ready
        /// Mounted already, and parked: it takes the look this change brings it in with, and is revealed after that.
        case needsLook
    }

    // MARK: - Properties
    private(set) var layers: [Layer] = []
    /// Counts the reveals, so only the last one removes the views that went out.
    private(set) var generation = 0
    private var nextOrder = 0

    var isEmpty: Bool { layers.isEmpty }

    // MARK: - Methods
    /// Starts with the view of `zoom` shown, when nothing is mounted yet.
    mutating func start(at zoom: CalendarZoom) {
        guard layers.isEmpty else { return }
        layers = [.resting(zoom)]
        nextOrder = 1
    }

    /// Mounts the view of `zoom` as the next one to come in, looking like `hidden`. A view that never got shown (a
    /// change that was left for another) is dropped; one that is still mounted is brought above the others and needs
    /// no warm-up.
    mutating func mount(_ zoom: CalendarZoom, hidden: CalendarZoomEffect) -> Mounting {
        layers.removeAll { $0.phase == .pending && $0.zoom != zoom }
        if let index = layers.firstIndex(where: { $0.zoom == zoom }) {
            layers[index].order = nextOrder
            nextOrder += 1
            guard layers[index].phase == .parked else { return .ready }
            layers[index].hidden = hidden
            layers[index].phase = .leaving
            return .needsLook
        }
        layers.append(Layer(zoom: zoom, phase: .pending, hidden: hidden, order: nextOrder))
        nextOrder += 1
        return .needsWarmUp
    }

    /// Shows the view of `zoom` and sends every other shown view out, looking like `hidden(zoom)` as it goes.
    mutating func reveal(_ zoom: CalendarZoom, hidden: (CalendarZoom) -> CalendarZoomEffect) {
        for index in layers.indices {
            if layers[index].zoom == zoom {
                layers[index].phase = .shown
            } else if layers[index].phase == .shown {
                layers[index].phase = .leaving
                layers[index].hidden = hidden(layers[index].zoom)
            }
        }
        generation += 1
    }

    /// Parks the views that went out, when `generation` is the last reveal: an earlier one finishing while a later
    /// change is under way must not hide a view that change is still moving.
    mutating func finish(_ generation: Int) {
        guard generation == self.generation else { return }
        for index in layers.indices where layers[index].phase == .leaving {
            layers[index].phase = .parked
            layers[index].hidden = CalendarZoomEffect(isParked: true)
        }
    }

    /// The zooms that have no view mounted.
    var unmounted: [CalendarZoom] {
        [CalendarZoom.month, .year, .day].filter { zoom in !layers.contains { $0.zoom == zoom } }
    }

    /// Mounts the view of `zoom` parked, when it is not mounted yet.
    mutating func park(_ zoom: CalendarZoom) {
        guard !layers.isEmpty, !layers.contains(where: { $0.zoom == zoom }) else { return }
        layers.append(Layer(zoom: zoom, phase: .parked, hidden: CalendarZoomEffect(isParked: true), order: nextOrder))
        nextOrder += 1
    }
}

// MARK: - Identity
extension CalendarZoom {

    /// A stable identity of the view of this zoom, for the hierarchy that mounts one view for each.
    var stageKey: Int {
        switch self {
        case .year: 0
        case .month: 1
        case .day: 2
        }
    }
}
