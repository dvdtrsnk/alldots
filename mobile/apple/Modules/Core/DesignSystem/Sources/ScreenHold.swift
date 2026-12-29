import SwiftUI

/// Which screens of a stack must stay as they are, because somebody has typed in them what was not sent yet, and which
/// have a write on its way. A view tells the first through `holdsScreen(_:)` and the second through
/// `tellsScreenWrites(_:)`; whoever replaces screens puts one into the environment and asks it.
@MainActor
public final class ScreenHold: ObservableObject {

    // MARK: - Properties
    /// Raised each time a view marks or releases its token. A view that is gone raises nothing.
    @Published public private(set) var changes = 0

    private var marked: [WeakToken] = []
    private var writers: [WeakToken] = []

    /// Whether a view that is still there holds the screen.
    public var isHeld: Bool { marked.contains { $0.token != nil } }

    /// Whether a view that is still there says now that a write of its screen is on its way.
    public var isWriting: Bool { writers.contains { $0.token?.isWriting?() == true } }

    // MARK: - Init
    public init() {}

    // MARK: - Methods
    func mark(_ token: ScreenHoldToken) {
        drop(token)
        marked.append(WeakToken(token: token))
        changes += 1
    }

    func release(_ token: ScreenHoldToken) {
        drop(token)
        changes += 1
    }

    func follow(_ token: ScreenHoldToken) {
        writers.removeAll { $0.token == nil || $0.token === token }
        writers.append(WeakToken(token: token))
    }

    private func drop(_ token: ScreenHoldToken) {
        marked.removeAll { $0.token == nil || $0.token === token }
    }

    private struct WeakToken {

        weak var token: ScreenHoldToken?
    }
}

/// What one view holds a screen with, or tells its writes with; it lives as long as the view's state.
final class ScreenHoldToken {

    var isWriting: (@MainActor () -> Bool)?
}

// MARK: - Environment
extension EnvironmentValues {

    @Entry public var screenHold: ScreenHold?
}

// MARK: - View
extension View {

    /// While `holds`, the `screenHold` of the environment counts the screen as held, also while a later screen covers
    /// it. Without one in the environment it does nothing.
    public func holdsScreen(_ holds: Bool) -> some View {
        modifier(ScreenHolding(holds: holds))
    }

    /// `isWriting` tells, whenever it is asked, whether a write of the screen is on its way. It is read from the model
    /// itself, which knows of a write as soon as the action that makes it returns.
    public func tellsScreenWrites(_ isWriting: @escaping @MainActor () -> Bool) -> some View {
        modifier(ScreenWriting(isWriting: isWriting))
    }
}

private struct ScreenWriting: ViewModifier {

    // MARK: - Dependencies
    let isWriting: @MainActor () -> Bool
    @Environment(\.screenHold)
    private var hold
    @State private var token = ScreenHoldToken()

    // MARK: - Body
    func body(content: Content) -> some View {
        content.onAppear {
            token.isWriting = isWriting
            hold?.follow(token)
        }
    }
}

private struct ScreenHolding: ViewModifier {

    // MARK: - Dependencies
    let holds: Bool
    @Environment(\.screenHold)
    private var hold
    @State private var token = ScreenHoldToken()

    // MARK: - Body
    func body(content: Content) -> some View {
        content
            // Not released on disappearing: a screen that a later one covers disappears too and keeps its text.
            .onChange(of: holds, initial: true) { _, holds in
                if holds {
                    hold?.mark(token)
                } else {
                    hold?.release(token)
                }
            }
    }
}
