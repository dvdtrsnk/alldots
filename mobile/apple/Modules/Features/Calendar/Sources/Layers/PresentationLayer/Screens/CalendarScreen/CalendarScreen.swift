import Combine
import CoreKit
import DesignSystem
import SwiftUI

/// The calendar: a year of months, a month of days or one day hour by hour, with the events and tasks of the day,
/// and the capsules for today, the calendars and the invitations. Every gesture goes to the shared ViewModel.
struct CalendarScreen: View {

    // MARK: - Dependencies
    @StateObject var viewModel: CalendarViewModel
    @Environment(\.scenePhase)
    private var scenePhase

    // MARK: - State
    @State var hasAppeared = false
    /// Counts the taps on Today, so the day view drops a day it chose that the shared state has not reached.
    @State var todayRequests = 0
    /// The Today taps made while the month was on screen, the only ones the month answers.
    @State var monthTodayRequests = 0
    /// The views of the zoom that are mounted; the shown one follows the shared state inside the animation of a change.
    @State var stage = CalendarZoomStage()
    /// The change whose view is mounted and being laid out, hidden, before the animation of the change starts, and
    /// the wait that starts it should the view not report its layout.
    @State var pending: PendingReveal?
    @State var warmUp: Task<Void, Never>?
    @State var parking: Task<Void, Never>?
    /// Flips with each change of zoom; see `CalendarFrameRateBeacon`.
    @State var isBeaconMoved = false
    /// The small months of the year view the last time it was laid out, and the size of the zoom space.
    @State var zoomSpaceSize = CGSize.zero
    /// Where the views last laid out the places a change of zoom moves between.
    @State var zoomMeasures = CalendarZoomMeasures()
    /// How far the shown view is scrolled, for the paper behind the calendar alone.
    @State var paperScroll = PaperScroll()
    /// How far the calendar lies below the top of the screen, under the status and navigation bars.
    @State var topBarsHeight: CGFloat = 0
    #if os(iOS)
    /// Moves the zooms' views in a change with Core Animation; the edges of the screen around the zoom space.
    @State var animator = CalendarZoomAnimator()
    @State var layerInsets = EdgeInsets()
    #endif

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
            .safeAreaInset(edge: .top, spacing: 0) {
                if viewModel.state.phase == .content, !viewModel.state.unavailableSpaces.isEmpty {
                    CalendarSpacesNotice(spaces: viewModel.state.unavailableSpaces)
                }
            }
            .safeAreaInset(edge: .bottom) {
                if viewModel.state.phase == .content {
                    CalendarBottomBar(
                        pendingInvitations: viewModel.state.pendingInvitations,
                        clipboard: viewModel.state.clipboard,
                        onToday: {
                            todayRequests += 1
                            // The month answers Today itself, as only it knows whether today is on the screen.
                            if viewModel.state.zoom == .month {
                                monthTodayRequests += 1
                            } else {
                                viewModel.navigate(.goToday)
                            }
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
            .onReceive(Self.localeChanges) { _ in
                CalendarDates.localeChanged()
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
                    zoomLayer(layer)
                        .zIndex(zIndex(of: layer))
                        .allowsHitTesting(layer.phase == .shown)
                        .accessibilityHidden(layer.phase != .shown)
                }
            }
            #if os(iOS)
            .overlay { CalendarZoomCanvas(views: animator.views) }
            // The zooms' views are laid out in the safe area the zoom space has, which the bars leave.
            .onGeometryChange(for: EdgeInsets.self, of: { $0.safeAreaInsets }, action: { layerInsets = $0 })
            #endif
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
                        // The old name goes at once and the new one comes in a moment later, with a gap between, as the
                        // system Calendar's does between a month and a day.
                        Text(back)
                            .id(back)
                            .transition(backTransition)
                    }
                    .animation(.smooth(duration: 0.2), value: back)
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

    /// How the back button's name changes: between a month and a day the old one fades out in two frames and the new
    /// one fades in over eleven, later going back to a month than coming to a day (measured on the system Calendar).
    var backTransition: AnyTransition {
        let removal = AnyTransition.opacity.animation(.linear(duration: 0.04).delay(0.02))
        switch viewModel.state.zoom {
        case .day:
            return .asymmetric(insertion: .opacity.animation(.linear(duration: 0.183).delay(0.133)), removal: removal)
        case .month:
            return .asymmetric(insertion: .opacity.animation(.linear(duration: 0.167).delay(0.183)), removal: removal)
        case .year:
            return AnyTransition(.blurReplace)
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

    /// The view of a layer in its own copy of the zoom space, beneath the look of the change: a view moving in or out
    /// reports where it rests, not where the change has carried it. On iOS it is hosted in a UIKit view of its own,
    /// which the change moves with Core Animation; elsewhere the change's look is a SwiftUI animation.
    @ViewBuilder
    func zoomLayer(_ layer: CalendarZoomStage.Layer) -> some View {
        let content = parkable(layer)
            .coordinateSpace(.named(CalendarZoomTransition.space))
            .onGeometryChange(for: CGSize.self, of: { $0.size }, action: { _ in
                if layer.phase == .pending { revealPending() }
            })
        #if os(iOS)
        // Laid over the zoom space rather than in it, so filling the screen does not make the zoom space larger.
        Color.clear.overlay {
            layerHost(layer, content: content)
        }
        .opacity(layer.phase == .shown ? 1 : 0)
        #else
        content.modifier(layer.phase == .shown ? layer.hidden.shown : layer.hidden)
        #endif
    }

    #if os(iOS)
    func layerHost(_ layer: CalendarZoomStage.Layer, content: some View) -> some View {
        CalendarLayerHost(
            zoom: layer.zoom,
            views: animator.views,
            insets: layerInsets,
            content: content
                .environment(\.calendarTopBarsHeight, topBarsHeight)
                .environment(\.calendarZoomMeasures, zoomMeasures)
                .environment(\.calendarDayParts, animator.views.dayParts)
        )
        .ignoresSafeArea()
    }
    #endif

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
                              todayRequests: monthTodayRequests, paper: paperScroll)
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

// MARK: - System notices
private extension CalendarScreen {

    /// The system's notice that the date changed (midnight passed or the clock was set), on the main thread.
    static var dayChanges: some Publisher<Notification, Never> {
        NotificationCenter.default.publisher(for: .NSCalendarDayChanged).receive(on: RunLoop.main)
    }

    /// The system's notice that the region, calendar or 24-hour setting changed, on the main thread.
    static var localeChanges: some Publisher<Notification, Never> {
        NotificationCenter.default.publisher(for: NSLocale.currentLocaleDidChangeNotification).receive(on: RunLoop.main)
    }
}
