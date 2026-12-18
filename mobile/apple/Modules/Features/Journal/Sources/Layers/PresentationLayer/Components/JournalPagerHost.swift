#if os(iOS)
import SwiftUI

/// Where the diary's pages are drawn sideways on iOS. The pages are SwiftUI views in a hosting controller; their
/// movement is the sublayer transform of the view that holds it, which the finger sets directly and a turn plays with
/// a Core Animation spring. The render server runs the spring at the display's rate whatever the main thread is
/// doing, so a turn stays smooth while the page that comes is still being laid out. SwiftUI animates a view's offset
/// frame by frame from the main thread.
@MainActor
final class JournalPagerLayer {

    // MARK: - Properties
    fileprivate weak var layer: CALayer?
    /// How far the pages are moved: by the finger, or by a turn to a width either way.
    private(set) var offset: CGFloat = 0
    private var generation = 0
    private var isResetPending = false
    private var pendingOffset: CGFloat = 0
    private var resetTask: Task<Void, Never>?

    /// Where the pages are drawn now, a turn under way included.
    var drawnOffset: CGFloat {
        let drawn = layer?.presentation()?.value(forKeyPath: "sublayerTransform.translation.x") as? CGFloat
        return drawn ?? offset
    }

    /// Whether a turn or a spring back is being played.
    var isAnimating: Bool {
        layer?.animation(forKey: Self.key) != nil
    }

    // MARK: - Moving
    /// Puts the pages `value` from their places at once; ends a turn under way.
    func set(_ value: CGFloat) {
        generation += 1
        isResetPending = false
        resetTask?.cancel()
        removeAnimation()
        offset = value
        apply(value)
    }

    /// Carries the pages from where they are drawn to `target` with a spring that settles without a bounce in
    /// `duration`, carrying on at `velocity` points a second; `completion` runs once they rest there, unless another
    /// move or the finger ended this one first.
    func animate(to target: CGFloat, velocity: CGFloat, duration: Double, completion: (() -> Void)? = nil) {
        guard let layer else {
            offset = target
            completion?()
            return
        }
        // After the slots took new places the pages go on from where they are drawn, measured from those places.
        let from = isResetPending ? pendingOffset : drawnOffset
        isResetPending = false
        resetTask?.cancel()
        generation += 1
        let id = generation
        removeAnimation()
        let omega = 2 * Double.pi / duration
        let spring = CASpringAnimation(keyPath: "sublayerTransform.translation.x")
        spring.fromValue = from
        spring.toValue = target
        spring.mass = 1
        spring.stiffness = omega * omega
        spring.damping = 2 * omega
        // The finger's speed as shares of the way left a second, so a flick carries on without overshooting.
        let way = target - from
        spring.initialVelocity = abs(way) < 1 ? 0 : min(max(velocity / way, -Self.fastest), Self.fastest)
        spring.duration = min(spring.settlingDuration, Self.longest)
        spring.preferredFrameRateRange = CAFrameRateRange(minimum: 80, maximum: 120, preferred: 120)
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        CATransaction.setCompletionBlock { [weak self] in
            guard let self, generation == id else { return }
            completion?()
        }
        offset = target
        layer.sublayerTransform = CATransform3DMakeTranslation(target, 0, 0)
        layer.add(spring, forKey: Self.key)
        CATransaction.commit()
    }

    /// The slots took new places while the pages were drawn `offset` from their old ones: the pages stay where they
    /// are drawn, a turn under way stopped there, until the hosted pages have been updated, and then go to `value`, the
    /// same place measured from the new places of the slots (the old offset after a turn came to rest is `0`). Moved
    /// before, they would show the old arrangement for a frame.
    func resetOnNextUpdate(to value: CGFloat = 0) {
        let drawn = drawnOffset
        generation += 1
        removeAnimation()
        apply(drawn)
        offset = value
        pendingOffset = value
        isResetPending = true
        resetTask?.cancel()
        resetTask = Task { @MainActor [weak self] in
            try? await Task.sleep(for: .milliseconds(120))
            if !Task.isCancelled { self?.flush() }
        }
    }

    /// Called as the hosted pages were updated.
    func flush() {
        guard isResetPending else { return }
        isResetPending = false
        resetTask?.cancel()
        removeAnimation()
        apply(pendingOffset)
    }

    fileprivate func attach(_ layer: CALayer) {
        self.layer = layer
        apply(offset)
    }

    // MARK: - Private
    private func removeAnimation() {
        layer?.removeAnimation(forKey: Self.key)
    }

    private func apply(_ value: CGFloat) {
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        layer?.sublayerTransform = CATransform3DMakeTranslation(value, 0, 0)
        CATransaction.commit()
    }

    private static let key = "journalPagerTurn"
    private static let longest: CFTimeInterval = 1
    private static let fastest: CGFloat = 8
}

/// Hosts the diary's three slots of pages in a UIKit view of its own, and moves them as `layer` says.
struct JournalPagerHost<Content: View>: UIViewControllerRepresentable {

    // MARK: - Dependencies
    let layer: JournalPagerLayer
    /// A finger came down on the pages, and the last one lifted.
    let onTouch: () -> Void
    let onLift: () -> Void
    let content: Content

    // MARK: - UIViewControllerRepresentable
    func makeUIViewController(context: Context) -> Controller {
        let controller = Controller(rootView: content)
        controller.onTouch = onTouch
        controller.onLift = onLift
        layer.attach(controller.view.layer)
        return controller
    }

    func updateUIViewController(_ controller: Controller, context: Context) {
        controller.host.rootView = content
        controller.onTouch = onTouch
        controller.onLift = onLift
        layer.attach(controller.view.layer)
        controller.host.view.layoutIfNeeded()
        layer.flush()
    }

    func sizeThatFits(
        _ proposal: ProposedViewSize,
        uiViewController controller: Controller,
        context: Context
    ) -> CGSize? {
        let fitting = CGSize(width: proposal.width ?? 0, height: UIView.layoutFittingExpandedSize.height)
        return controller.host.sizeThatFits(in: fitting)
    }

    // MARK: - Types
    /// Holds the hosting controller as large as itself. Its own layer's sublayer transform moves the hosted pages, so
    /// the frame SwiftUI gives it is never touched by the movement.
    final class Controller: UIViewController {

        let host: UIHostingController<Content>
        var onTouch: () -> Void = {}
        var onLift: () -> Void = {}

        init(rootView: Content) {
            host = UIHostingController(rootView: rootView)
            super.init(nibName: nil, bundle: nil)
            host.safeAreaRegions = []
            host.sizingOptions = []
        }

        @available(*, unavailable)
        required init?(coder: NSCoder) { nil }

        override func viewDidLoad() {
            super.viewDidLoad()
            view.backgroundColor = .clear
            view.clipsToBounds = false
            addChild(host)
            host.view.frame = view.bounds
            host.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
            host.view.backgroundColor = .clear
            view.addSubview(host.view)
            host.didMove(toParent: self)
            // Tells of every touch on the pages and recognizes nothing, so a touch catches a turn under way as a
            // system scroll view's does, and every other gesture goes on.
            view.addGestureRecognizer(JournalAxisTouchCatcher(
                onTouch: { [weak self] in self?.onTouch() },
                onLift: { [weak self] in self?.onLift() }
            ))
        }
    }
}
#endif
