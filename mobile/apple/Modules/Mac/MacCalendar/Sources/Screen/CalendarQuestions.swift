import Combine
import CoreKit
import ItemMoves
import MacKit
import SwiftUI

/// What the calendar asks before it goes on: which occurrences of a repeating event a move or a removal is for, whether
/// a calendar is deleted with its events; and what it says when a change was refused.
struct CalendarQuestions: ViewModifier {

    // MARK: - Dependencies
    @ObservedObject var board: CalendarBoard
    @ObservedObject var calendars: CalendarListStore

    // MARK: - Body
    func body(content: Content) -> some View {
        content
            .modifier(CalendarScopeQuestion(isAsking: board.state.askingScope != nil) { scope in
                board.send(.gesture(scope.map(CalendarGesture.applyScope) ?? .cancelScope))
            })
            .alert(
                Text("calendar.delete.repeating", bundle: .module),
                isPresented: Binding(get: { board.deleting != nil }, set: { if !$0 { board.deleting = nil } }),
                actions: {
                    Button(role: .destructive) { board.answerDelete(following: false) } label: {
                        Text("calendar.delete.thisEvent", bundle: .module)
                    }
                    Button(role: .destructive) { board.answerDelete(following: true) } label: {
                        Text("calendar.delete.futureEvents", bundle: .module)
                    }
                    Button(role: .cancel) { board.deleting = nil } label: {
                        Text("calendar.scope.cancel", bundle: .module)
                    }
                }
            )
            .alert(
                Text("calendar.problem.title", bundle: .module),
                isPresented: Binding(
                    get: { board.state.problem }, set: { if !$0 { board.send(.edit(.dismissProblem)) } }
                ),
                actions: { Button { } label: { Text("calendar.problem.dismiss", bundle: .module) } },
                message: { Text(verbatim: board.state.problemFailure.macMessage) }
            )
            .background { calendarQuestions }
            // The page asks, not the popover of the item: an alert on a popover would close with it.
            .background {
                Color.clear.background {
                    Color.clear.itemMoveQuestion(
                        board.asking?.store.currentState.move ?? ItemMoveView(),
                        isReady: board.asking?.store.currentState.askingScope == false,
                        // What was typed is written first; the details take no change once the item moves.
                        confirm: { board.asking?.send(.confirmMove) },
                        dismiss: { board.asking?.store.send(.dismissMove) }
                    )
                }
            }
    }

    private var calendarQuestions: some View {
        Color.clear
            .alert(
                Text(verbatim: CalendarItem.words("calendars.delete.title", deletedName)),
                isPresented: Binding(
                    get: { calendars.state.impact != nil }, set: { if !$0 { calendars.send(.cancelDelete) } }
                ),
                presenting: calendars.state.impact,
                actions: { _ in
                    Button(role: .destructive) { calendars.write(.confirmDelete) } label: {
                        Text("calendars.delete.confirm", bundle: .module)
                    }
                    Button(role: .cancel) { calendars.send(.cancelDelete) } label: {
                        Text("calendars.delete.cancel", bundle: .module)
                    }
                },
                message: { Text(verbatim: $0.words) }
            )
            .background {
                Color.clear.alert(
                    Text("calendar.problem.title", bundle: .module),
                    isPresented: Binding(
                        get: { calendars.state.problem }, set: { if !$0 { calendars.send(.dismissProblem) } }
                    ),
                    actions: { Button { } label: { Text("calendar.problem.dismiss", bundle: .module) } },
                    message: { Text(verbatim: calendars.state.problemFailure.macMessage) }
                )
            }
    }

    private var deletedName: String {
        calendars.state.impact.flatMap { impact in
            calendars.state.calendars.first { $0.id == impact.calendarId }?.name
        } ?? ""
    }
}

/// Reads the calendar again when it may have changed unseen: the page or the app came to the front, or the date turned;
/// and writes days and times anew when the region changed.
struct CalendarNotices: ViewModifier {

    // MARK: - Dependencies
    let board: CalendarBoard
    let isActive: Bool

    // MARK: - Body
    func body(content: Content) -> some View {
        content
            .onChange(of: isActive) { _, isActive in if isActive { board.send(.navigation(.refresh)) } }
            .onReceive(Self.notice(NSApplication.didBecomeActiveNotification)) { _ in
                if isActive { board.send(.navigation(.refresh)) }
            }
            .onReceive(Self.notice(.NSCalendarDayChanged)) { _ in board.send(.navigation(.refresh)) }
            .onReceive(Self.notice(NSLocale.currentLocaleDidChangeNotification)) { _ in
                CalendarFormats.localeChanged()
                board.drawAgain()
            }
    }

    private static func notice(_ name: Notification.Name) -> some Publisher<Notification, Never> {
        NotificationCenter.default.publisher(for: name).receive(on: RunLoop.main)
    }
}
