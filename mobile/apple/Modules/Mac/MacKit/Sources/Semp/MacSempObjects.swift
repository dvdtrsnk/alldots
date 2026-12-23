import Combine
import CoreKit
import SwiftUI

/// What the pages of a window hand to its Semp panel. The conversation of the panel takes the objects into its next
/// message and offers to talk about `subject`.
@MainActor
public final class MacSempObjects: ObservableObject {

    // MARK: - Published Properties
    /// The objects that wait to be attached, dropped on the panel or given with `MacNavigator.showSemp(_:about:)`.
    @Published public private(set) var waiting: [SempTarget] = []
    /// The thing the page in front shows, the one in the peek while it is open, if the page says so with
    /// `.macSempSubject(_:)`.
    @Published public private(set) var subject: SempTarget?

    private var following: AnyCancellable?

    // MARK: - Init
    public init() {}

    // MARK: - Methods
    /// Takes what the page of `context` is about as the subject, from now until the next page is followed.
    public func follow(_ context: MacPageContext) {
        following = context.$subject.removeDuplicates().sink { [weak self] in self?.subject = $0 }
    }

    public func add(_ objects: [SempTarget]) {
        var next = waiting
        for object in objects where !next.contains(object) { next.append(object) }
        if next != waiting { waiting = next }
    }

    /// Hands the waiting objects to one conversation.
    public func take() -> [SempTarget] {
        defer { if !waiting.isEmpty { waiting = [] } }
        return waiting
    }
}

// MARK: - Environment
extension EnvironmentValues {

    @Entry public var macSempObjects: MacSempObjects?
}

// MARK: - Subject
extension View {

    /// Says what this page is about, for "Ask about this page" of the Semp panel.
    public func macSempSubject(_ subject: SempTarget?) -> some View {
        modifier(MacSempSubjectModifier(subject: subject))
    }
}

private struct MacSempSubjectModifier: ViewModifier {

    let subject: SempTarget?
    @Environment(\.macPageContext)
    private var context

    func body(content: Content) -> some View {
        content.onChange(of: subject, initial: true) { context?.setSubject(subject) }
    }
}
