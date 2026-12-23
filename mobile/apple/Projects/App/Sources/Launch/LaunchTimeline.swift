import Foundation

/// When each part of the launch animation happens, in seconds since the app took the launch screen over. Every value
/// is a function of that time alone, so a frame that comes late is drawn where the animation is by then.
enum LaunchTimeline {

    // MARK: - Moments
    /// The logo is finished: the app is uncovered from now on, as soon as it has something to show.
    static let rest = 1.8
    /// The same moment with reduced motion, where the logo only fades in.
    static let calmRest = 1.1
    /// How long the logo is on its way from one place to the next when it turns into the wordmark of a screen.
    static let flight = 0.55
    /// How long the finished wordmark stands in the middle of the window.
    static let reading = 0.15
    /// How long the logo takes to fade out over the screen's wordmark.
    static let landing = 0.15
    /// The stroke through the dots starts and ends.
    static let strokeStart = 0.86
    static let strokeEnd = 1.36
    /// How long a leg takes to grow to its full width once the stroke has passed.
    static let inflation = 0.34

    // MARK: - Dots
    /// How far a dot of the paper `distance` points from the gold one has come out, `0...1`.
    static func dotArrival(distance: Double, at time: Double) -> Double {
        easeOut(progress(time, from: 0.26 + distance * 0.0016, lasting: 0.3))
    }

    /// How much of a dot that is not part of the letter is left, `0...1`: the paper's dots go once the stroke is drawn.
    static func dotRemainder(distance: Double, at time: Double) -> Double {
        1 - smooth(progress(time, from: 1.2 + distance * 0.0012, lasting: 0.3))
    }

    /// How far the dot of the letter at `place` along the stroke has grown and taken its colour, a little over 1 as it
    /// overshoots.
    static func dotGrowth(place: Double, at time: Double) -> Double {
        overshoot(progress(time, from: 0.56 + place * 0.14, lasting: 0.24))
    }

    // MARK: - Letter
    /// How far along the letter the stroke is, from the left foot (0) over the top (0.5) to the right foot (1).
    static func strokeHead(at time: Double) -> Double {
        let run = progress(time, from: strokeStart, lasting: strokeEnd - strokeStart)
        return run < 0.5 ? 2 * run * run : 1 - pow(2 - 2 * run, 2) / 2
    }

    /// When the stroke passes `place`: the inverse of `strokeHead`.
    static func strokePasses(_ place: Double) -> Double {
        let run = place < 0.5 ? (place / 2).squareRoot() : 1 - ((1 - place) / 2).squareRoot()
        return strokeStart + (strokeEnd - strokeStart) * run
    }

    /// The width of a leg at `place` against its full width, a little over 1 as it overshoots.
    static func legWidth(place: Double, at time: Double) -> Double {
        overshoot(progress(time, from: strokePasses(place) + 0.02, lasting: inflation))
    }

    /// How visible the light edge of the finished legs is.
    static func edgeLight(at time: Double) -> Double {
        smooth(progress(time, from: 1.45, lasting: 0.3))
    }

    /// How visible the whole letter is with reduced motion, where it is not drawn but fades in.
    static func calmLetter(at time: Double) -> Double {
        smooth(progress(time, from: 0.2, lasting: 0.4))
    }

    // MARK: - Gold dot
    /// The size of the gold dot against the size in the logo. It draws in before the paper's dots come out, swells as
    /// the letter is finished, and breathes while the finished logo waits.
    static func goldScale(at time: Double) -> Double {
        let drawsIn = sin(progress(time, from: 0.2, lasting: 0.22) * .pi)
        let swells = sin(progress(time, from: 1.4, lasting: 0.3) * .pi)
        let breathes = time > rest ? sin((time - rest) / 1.2 * 2 * .pi) : 0
        return 1 - 0.13 * drawsIn + 0.07 * swells + 0.045 * breathes
    }

    // MARK: - Curves
    /// Where `time` is in the span that starts at `start` and lasts `duration`, `0...1`.
    static func progress(_ time: Double, from start: Double, lasting duration: Double) -> Double {
        min(max((time - start) / duration, 0), 1)
    }

    static func smooth(_ value: Double) -> Double {
        value * value * (3 - 2 * value)
    }

    private static func easeOut(_ value: Double) -> Double {
        1 - pow(1 - value, 3)
    }

    private static func overshoot(_ value: Double) -> Double {
        // Exactly 0 before the start, which the rounding of the curve below misses.
        guard value > 0 else { return 0 }
        let pull = 0.9
        return 1 + (pull + 1) * pow(value - 1, 3) + pull * pow(value - 1, 2)
    }
}
