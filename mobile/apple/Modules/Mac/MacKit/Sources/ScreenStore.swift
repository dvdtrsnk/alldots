import Combine
import CoreKit
import SwiftUI

/// The state of one shared screen model for SwiftUI, which every page of the Mac app uses instead of a ViewModel of its
/// own: it republishes the state, forwards actions and hands each effect to the page. It owns the model; releasing it
/// closes the shared ViewModel behind the model.
///
/// Create it in `StateObject(wrappedValue:)`, whose autoclosure SwiftUI runs once per screen identity, and observe it
/// with `.observing(_:onEffect:)`:
///
///     init(models: any ScreenModelFactory) {
///         _store = StateObject(wrappedValue: ScreenStore(models.makeHabits()))
///     }
@MainActor
public final class ScreenStore<State: Equatable & Sendable, Action: Sendable, Effect: Sendable>: ObservableObject {

    // MARK: - Dependencies
    private let model: any ScreenModel<State, Action, Effect>

    // MARK: - Published Properties
    @Published public private(set) var state: State

    /// Whether `sendNow` was used: a state from the stream can then be older than the one the store holds.
    private var readsModel = false
    /// The state of the model at this moment, which the store takes a turn of the run loop later.
    public var currentState: State { model.state }

    // MARK: - Init
    public init(_ model: any ScreenModel<State, Action, Effect>) {
        self.model = model
        state = model.state
    }

    // MARK: - Methods
    public func send(_ action: Action) {
        model.send(action)
    }

    /// Sends `action` and takes the state it left before returning, for an editor whose next key works on what the last
    /// one did. Only for a model whose answer to the action is complete at once.
    public func sendNow(_ action: Action) {
        readsModel = true
        model.send(action)
        take(model.state)
    }

    /// Sends `action`, which writes, and keeps the store until `isWriting` ends: a page that closes meanwhile would
    /// otherwise release the shared ViewModel and cancel the write with it.
    public func send(
        _ action: Action,
        keepingWhile isWriting: @escaping @MainActor (State) -> Bool,
        isRefused: @escaping @MainActor (State) -> Bool = { _ in false }
    ) {
        send(action)
        keep(while: isWriting, isRefused: isRefused)
    }

    /// Keeps the store of a page that goes away until `isWriting` ends. The end of the app waits for it too, and asks
    /// the person when `isRefused` then says that it was not saved.
    public func keep(
        while isWriting: @escaping @MainActor (State) -> Bool,
        isRefused: @escaping @MainActor (State) -> Bool = { _ in false }
    ) {
        MacPageWork.shared.keep(while: { isWriting(self.currentState) }, isRefused: { isRefused(self.currentState) })
    }

    /// Applies states and hands effects to `onEffect` until the surrounding task is cancelled. One observer at a time:
    /// a newer one takes the effects over.
    public func observe(onEffect: @escaping @MainActor @Sendable (Effect) -> Void = { _ in }) async {
        await model.observe(
            onState: { [weak self] state in
                guard let self else { return }
                take(readsModel ? model.state : state)
            },
            onEffect: onEffect
        )
    }

    private func take(_ state: State) {
        if self.state != state { self.state = state }
    }
}

// MARK: - Observation
extension View {

    /// Keeps `store` following its model while this view is on screen and hands its effects to `onEffect`, which the
    /// page maps to its `MacNavigator`.
    public func observing<State, Action, Effect>(
        _ store: ScreenStore<State, Action, Effect>,
        onEffect: @escaping @MainActor @Sendable (Effect) -> Void = { _ in }
    ) -> some View {
        modifier(StoreObservation(store: store, onEffect: onEffect))
    }
}

/// A type of its own, not `.task` in the function above: an optimized build looks through the function from the modules
/// that call it, and the result of `.task` has no symbol there to link.
private struct StoreObservation<State: Equatable & Sendable, Action: Sendable, Effect: Sendable>: ViewModifier {

    let store: ScreenStore<State, Action, Effect>
    let onEffect: @MainActor @Sendable (Effect) -> Void

    func body(content: Content) -> some View {
        content.task(id: ObjectIdentifier(store)) { await store.observe(onEffect: onEffect) }
    }
}

// MARK: - Factory
extension EnvironmentValues {

    /// The screen models of the app, for a popover or a part of a page that makes a model of its own; nil in a preview
    /// that provides none. A page gets the factory in `MacAreaPages.view(for:models:)`.
    @Entry public var screenModels: (any ScreenModelFactory)?
    /// The models of the tenant of the page a view is in, for what reads or writes the content of that page.
    @Entry public var contentModels: (any ContentScreenModelFactory)?
}
