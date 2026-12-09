import Combine
import CoreKit
import DesignSystem
import SwiftUI

/// The calendar: a year of months, a month of days or one day hour by hour, with the events and tasks of the day,
/// and the capsules for today, the calendars and the invitations. Every gesture goes to the shared ViewModel.
struct CalendarScreen: View {

    // MARK: - Dependencies
    @StateObject private var viewModel: CalendarViewModel
    @Environment(\.scenePhase)
    private var scenePhase

    // MARK: - State
    @State private var hasAppeared = false
    /// Counts the taps on Today, so the day view drops a day it chose that the shared state has not reached.
    @State private var todayRequests = 0
    /// The views of the zoom that are mounted; the shown one follows the shared state inside the animation of a change.
    @State private var stage = CalendarZoomStage()
    /// The change whose view is mounted and being laid out, hidden, before the animation of the change starts, and
    /// the wait that starts it should the view not report its layout.
    @State private var pending: PendingReveal?
    @State private var warmUp: Task<Void, Never>?
    @State private var parking: Task<Void, Never>?
    /// Flips with each change of zoom; see `CalendarFrameRateBeacon`.
    @State private var isBeaconMoved = false
    /// The small months of the year view the last time it was laid out, and the size of the zoom space.
    @State private var zoomSpaceSize = CGSize.zero
    /// Where the views last laid out the places a change of zoom moves between.
    @State private var zoomMeasures = CalendarZoomMeasures()
    /// How far the shown view is scrolled, for the paper behind the calendar alone.
    @State private var paperScroll = PaperScroll()
    /// How far the calendar lies below the top of the screen, under the status and navigation bars.
    @State private var topBarsHeight: CGFloat = 0

    // MARK: - Init
    init(viewModel: @autoclosure @escaping () -> CalendarViewModel) {
        _viewModel = StateObject(wrappedValue: viewModel())
    }

    // MARK: - Body
    var body: some View {
        content
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(CalendarIdentifiers.screen)
            // A month and a year carry their large title in the content, as the system Calendar does.
            .navigationTitle(Text(verbatim: ""))
            .inlineNavigationTitle()
            .toolbar { toolbar }
            // Today answers as starting to select rows does in a note: a soft impact.
            .sensoryFeedback(.impact(flexibility: .soft), trigger: todayRequests)
            .safeAreaInset(edge: .bottom) {
                if viewModel.state.phase == .content {
                    CalendarBottomBar(
                        pendingInvitations: viewModel.state.pendingInvitations,
                        clipboard: viewModel.state.clipboard,
                        onToday: {
                            todayRequests += 1
                            // The month answers Today itself, as only it knows whether today is on the screen.
                            if viewModel.state.zoom != .month { viewModel.navigate(.goToday) }
                        },
                        onCalendars: { viewModel.open(.calendars) },
                        onInvitations: { viewModel.open(.invitations) }
                    )
                }
            }
            .alert(
                Text("calendar.problem.title", bundle: .module),
                isPresented: problem
            ) {
                Button { viewModel.edit(.dismissProblem) } label: { Text("calendar.problem.dismiss", bundle: .module) }
            } message: {
                Text(FailureKind.message(for: viewModel.state.problemFailure))
            }
            .task { await viewModel.observe() }
            .onAppear {
                if hasAppeared { viewModel.navigate(.refresh) }
                hasAppeared = true
            }
            .onChange(of: scenePhase) { _, phase in
                if phase == .active { viewModel.navigate(.refresh) }
            }
            // The date changed while the calendar was open: the answer names the new today, which the day view shows.
            .onReceive(Self.dayChanges) { _ in
                viewModel.navigate(.refresh)
            }
    }
}

// MARK: - Subviews
private extension CalendarScreen {

    @ViewBuilder var content: some View {
        switch viewModel.state.phase {
        case .loading:
            StatusView(.loading)
        case .failure(let failure):
            StatusView(
                .failure(message: Text(FailureKind.message(for: failure)), retry: { viewModel.navigate(.retry) })
            )
        case .content:
            // One view for each zoom that is mounted: the view coming in lies above the one going out, and each keeps
            // its place in the hierarchy, and its scroll, from the moment it is mounted until it is removed.
            ZStack {
                ForEach(zoomLayers, id: \.zoom.stageKey) { layer in
                    parkable(layer)
                        // Measured in its own copy of the zoom space, beneath the look of the change: a view moving
                        // in or out reports where it rests, not where the change has carried it.
                        .coordinateSpace(.named(CalendarZoomTransition.space))
                        .modifier(layer.phase == .shown ? layer.hidden.shown : layer.hidden)
                        .zIndex(zIndex(of: layer))
                        .allowsHitTesting(layer.phase == .shown)
                        .accessibilityHidden(layer.phase != .shown)
                        .onGeometryChange(for: CGSize.self, of: { $0.size }, action: { _ in
                            if layer.phase == .pending { revealPending() }
                        })
                }
            }
            // A hidden month header tells how tall the real one is, so a first change from a day to a month knows
            // where the month's row of the day lies.
            .background(alignment: .top) {
                CalendarMonthHeader(title: CalendarDates.monthName(viewModel.state.selectedDay))
                    .hidden()
                    .accessibilityHidden(true)
                    .onGeometryChange(for: CGFloat.self, of: { $0.size.height }, action: { height in
                        zoomMeasures.monthHeaderHeight = height
                    })
            }
            .coordinateSpace(.named(CalendarZoomTransition.space))
            // The diary's paper, its haze moving with the shown view's scroll.
            .background {
                PaperBackground(scroll: paperScroll)
            }
            .onGeometryChange(for: CGSize.self, of: { $0.size }, action: { zoomSpaceSize = $0 })
            .onGeometryChange(for: CGFloat.self, of: { $0.frame(in: .global).minY }, action: { topBarsHeight = $0 })
            .environment(\.calendarTopBarsHeight, topBarsHeight)
            .environment(\.calendarZoomMeasures, zoomMeasures)
            .overlay(alignment: .topLeading) { CalendarFrameRateBeacon(isMoved: isBeaconMoved) }
            .onAppear { stage.start(at: viewModel.state.zoom) }
            .onAppear { scheduleParking() }
            .onChange(of: viewModel.state.zoom) { old, new in
                beginZoomChange(from: old, to: new)
            }
            .onDisappear {
                warmUp?.cancel()
                parking?.cancel()
            }
        }
    }

    @ToolbarContentBuilder var toolbar: some ToolbarContent {
        PlainToolbarItem(placement: .navigation) {
            if let back = backLabel {
                // The arrow and the month or year it goes to, as a navigation back button shows them; a toolbar
                // would reduce a `Label` to its icon.
                Button { goBack() } label: {
                    HStack(spacing: 4) {
                        Image(systemName: "chevron.backward")
                        // The name blurs into the next one, as a navigation back button's does.
                        Text(back)
                            .id(back)
                            .transition(.blurReplace)
                    }
                    .animation(CalendarZoomTransition.animation, value: back)
                }
                .accessibilityLabel(Text(back))
                .accessibilityIdentifier(CalendarIdentifiers.back)
            }
        }
        PlainToolbarItem(placement: .primaryAction) {
            // How the calendar shows, as the system Calendar offers it: the days one by one, or a list. Single Day
            // opens the selected day from the month or the year; the day view is already it.
            Menu {
                Button {
                    viewModel.navigate(.show(zoom: .day, day: viewModel.state.selectedDay))
                } label: {
                    if viewModel.state.zoom == .day {
                        Label { Text("calendar.view.singleDay", bundle: .module) } icon: {
                            Image(systemName: "checkmark")
                        }
                    } else {
                        Text("calendar.view.singleDay", bundle: .module)
                    }
                }
                Button { viewModel.open(.agenda(day: viewModel.state.selectedDay)) } label: {
                    Text("calendar.view.list", bundle: .module)
                }
            } label: {
                Label { Text("calendar.view", bundle: .module) } icon: { Image(systemName: "list.bullet") }
            }
            .accessibilityIdentifier(CalendarIdentifiers.agenda)
        }
        PlainToolbarItem(placement: .primaryAction) {
            Button { viewModel.search() } label: {
                Label { Text("calendar.search", bundle: .module) } icon: { Image(systemName: "magnifyingglass") }
            }
        }
        PlainToolbarItem(placement: .primaryAction) {
            Button { viewModel.open(.newItem(day: viewModel.state.selectedDay)) } label: {
                Label { Text("calendar.new", bundle: .module) } icon: { Image(systemName: "plus") }
            }
            .accessibilityIdentifier(CalendarIdentifiers.newItem)
        }
    }

    /// What the back button says: the month a day is in, or the year a month is in; a year has none.
    var backLabel: String? {
        switch viewModel.state.zoom {
        case .day: CalendarDates.monthName(viewModel.state.selectedDay)
        case .month: "\(CalendarDates.year(viewModel.state.selectedDay))"
        case .year: nil
        }
    }

    func goBack() {
        let zoom: CalendarZoom = viewModel.state.zoom == .day ? .month : .year
        viewModel.navigate(.show(zoom: zoom, day: viewModel.state.selectedDay))
    }

    /// The row of the month grid the selected day is in.
    var rowIndex: Int { (viewModel.state.monthGrid.firstIndex(of: viewModel.state.selectedDay) ?? 0) / 7 }

    /// How far the selected day's row lies from the row last measured.
    var rowMove: CGFloat {
        CGFloat(rowIndex - zoomMeasures.monthRowIndex) * (zoomMeasures.monthRow?.height ?? 0)
    }

    /// Where the selected day's number lies in a month that was not shown yet: below the header, in its week's row,
    /// at the top of the cell, with the selected month scrolled to the top as a month view first shows it.
    var estimatedMonthDay: CGRect? {
        guard let header = zoomMeasures.monthHeaderHeight, zoomSpaceSize.height > header else { return nil }
        let rowHeight = CalendarMonthZoom.storedHeight()
        let top = header + CGFloat(rowIndex) * rowHeight + CalendarMonthCell.digitTop
        return CGRect(x: 0, y: top, width: CalendarMonthCell.digitSize, height: CalendarMonthCell.digitSize)
    }

    /// The views to mount: those of the stage, or the one of the zoom on screen before the stage has started.
    var zoomLayers: [CalendarZoomStage.Layer] {
        stage.isEmpty ? [.resting(viewModel.state.zoom)] : stage.layers
    }

    /// Later views lie above earlier ones, except that a month lies above a day it changes to or from, so its rows
    /// sliding down out of the screen uncover the day's timeline, and its row of the selected day covers the strip it
    /// turns into, as the system Calendar's do.
    func zIndex(of layer: CalendarZoomStage.Layer) -> Double {
        let layers = zoomLayers
        let top = layers.map(\.order).max() ?? 0
        let isOverDay = layer.zoom == .month && layers.contains { $0.zoom == .day && $0.phase != .parked }
        return Double(isOverDay ? top + 1 : layer.order)
    }

    /// The view of a layer, which is not evaluated for a new state while the layer is parked.
    func parkable(_ layer: CalendarZoomStage.Layer) -> some View {
        let isParked = layer.phase == .parked
        layer.visibility.isShown = layer.phase == .shown
        return CalendarParkGate(
            isParked: isParked,
            state: viewModel.state,
            todayRequests: todayRequests,
            newEvent: viewModel.newEvent
        ) {
            zoomView(layer.zoom)
        }
        .equatable()
        .environment(\.calendarLayerVisibility, layer.visibility)
    }

    @ViewBuilder
    func zoomView(_ zoom: CalendarZoom) -> some View {
        switch zoom {
        case .day:
            CalendarDayView(
                state: viewModel.state,
                viewModel: viewModel,
                newEvent: viewModel.newEvent,
                todayRequests: todayRequests,
                paper: paperScroll
            )
        case .month:
            CalendarMonthView(state: viewModel.state, viewModel: viewModel,
                              todayRequests: todayRequests, paper: paperScroll)
        case .year:
            CalendarYearView(state: viewModel.state, viewModel: viewModel, paper: paperScroll)
        }
    }

    var problem: Binding<Bool> {
        Binding(
            get: { viewModel.state.problem },
            set: { if !$0, viewModel.state.problem { viewModel.edit(.dismissProblem) } }
        )
    }
}

// MARK: - Change of zoom
private extension CalendarScreen {

    /// A change whose view is mounted and waits to be laid out.
    struct PendingReveal {

        let zoom: CalendarZoom
        let change: CalendarZoomTransition
    }

    /// Mounts the view of `new` hidden, so it is laid out while the one on screen still stands, and reveals it in the
    /// animation of the change once it has been (at once when it was still mounted).
    func beginZoomChange(from old: CalendarZoom, to new: CalendarZoom) {
        guard !stage.isEmpty else {
            stage.start(at: new)
            return
        }
        let day = viewModel.state.selectedDay
        let change = CalendarZoomTransition(
            source: old,
            target: new,
            month: CalendarDates.month(day),
            monthFrame: zoomMeasures.monthFrames[CalendarDates.month(day)],
            space: zoomSpaceSize,
            stripDay: zoomMeasures.stripDay,
            monthDay: zoomMeasures.monthDay?.offsetBy(dx: 0, dy: rowMove) ?? estimatedMonthDay
        )
        warmUp?.cancel()
        parking?.cancel()
        pending = nil
        switch stage.mount(new, hidden: change.effect(for: new)) {
        case .ready:
            reveal(new, in: change)
        case .needsLook:
            // The look it comes in with is set in this pass; the animation starts in the next one.
            warmUp = Task {
                await Task.yield()
                guard !Task.isCancelled else { return }
                reveal(new, in: change)
            }
        case .needsWarmUp:
            pending = PendingReveal(zoom: new, change: change)
            warmUp = Task {
                try? await Task.sleep(for: CalendarZoomTransition.warmUp)
                guard !Task.isCancelled else { return }
                revealPending()
            }
        }
    }

    /// Mounts the views of the zooms that are not mounted, one after another and unseen, once the calendar has been
    /// still for a moment, so a change brings in a view that is already laid out.
    func scheduleParking() {
        parking?.cancel()
        parking = Task {
            for zoom in stage.unmounted {
                try? await Task.sleep(for: .milliseconds(450))
                guard !Task.isCancelled else { return }
                stage.park(zoom)
            }
        }
    }

    func revealPending() {
        guard let reveal = pending else { return }
        pending = nil
        warmUp?.cancel()
        self.reveal(reveal.zoom, in: reveal.change)
    }

    /// Shows the view of `zoom` and sends the others out, in the animation of the change; another view starts at its
    /// own place, with the haze at the top.
    func reveal(_ zoom: CalendarZoom, in change: CalendarZoomTransition) {
        let generation = stage.generation + 1
        withAnimation(CalendarZoomTransition.animation) {
            isBeaconMoved.toggle()
            stage.reveal(zoom) { change.effect(for: $0) }
            paperScroll.offset = 0
        } completion: {
            stage.finish(generation)
            scheduleParking()
        }
    }
}

// MARK: - Preview
#Preview {
    NavigationStack {
        CalendarScreen(
            viewModel: CalendarViewModel(
                model: ScriptedCalendarScreenModel(state: CalendarPreviewData.state()),
                router: PreviewCalendarRouter()
            )
        )
    }
}

// MARK: - Day changes
private extension CalendarScreen {

    /// The system's notice that the date changed (midnight passed or the clock was set), on the main thread.
    static var dayChanges: some Publisher<Notification, Never> {
        NotificationCenter.default.publisher(for: .NSCalendarDayChanged).receive(on: RunLoop.main)
    }
}
