import CoreKit
import SwiftUI

/// Wraps the view of one zoom so that, while it is parked (mounted and laid out, unseen), a new state does not
/// evaluate it; it takes the state when it comes in. Anything else is compared as the views of the calendar are.
struct CalendarParkGate<Content: View>: View, Equatable {

    // MARK: - Properties
    let isParked: Bool
    let state: CalendarState
    let todayRequests: Int
    let content: () -> Content

    // MARK: - Body
    var body: some View {
        content()
    }

    // MARK: - Equatable
    nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
        guard lhs.isParked == rhs.isParked else { return false }
        return lhs.isParked || (lhs.state == rhs.state && lhs.todayRequests == rhs.todayRequests)
    }
}
