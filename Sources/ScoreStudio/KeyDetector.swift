import Foundation
import AVFoundation
import Accelerate

/// Musical key + tempo estimation (chroma + Krumhansl-Kessler profiles, spectral-flux autocorrelation).
enum KeyDetector {
    enum DetectError: Error { case unreadable, tooShort }

    static let kkMajor: [Double] = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88]
    static let kkMinor: [Double] = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17]
    static let tMajor: [Double] = [0.748, 0.060, 0.488, 0.082, 0.670, 0.460, 0.096, 0.715, 0.104, 0.366, 0.057, 0.400]
    static let tMinor: [Double] = [0.712, 0.084, 0.474, 0.618, 0.049, 0.460, 0.105, 0.747, 0.404, 0.067, 0.133, 0.330]
    static let profileSet = ProcessInfo.processInfo.environment["SS_PROFILE"] ?? "t"
    static let chromaMode = ProcessInfo.processInfo.environment["SS_CHROMA"] ?? "sqrt"
    static var majorProfile: [Double] { profileSet == "t" ? tMajor : kkMajor }
    static var minorProfile: [Double] { profileSet == "t" ? tMinor : kkMinor }

    static func analyze(url: URL, maxSeconds: Double = 240) throws -> ReferenceAnalysis {
        let (mono, sr) = try loadMono(url: url, targetRate: 11025, maxSeconds: maxSeconds)
        guard mono.count > Int(sr * 3) else { throw DetectError.tooShort }
        let chroma = computeChroma(mono, sr: sr)
        let (key, conf, cands) = matchKey(chroma)
        let bpm = estimateBPM(mono, sr: sr)
        return ReferenceAnalysis(key: key, confidence: conf, candidates: cands, bpm: bpm, chroma: chroma)
    }

    // MARK: Decode

    static func loadMono(url: URL, targetRate: Double, maxSeconds: Double) throws -> ([Float], Double) {
        guard let file = try? AVAudioFile(forReading: url) else { throw DetectError.unreadable }
        let sr = file.processingFormat.sampleRate
        let factor = max(1, Int((sr / targetRate).rounded()))
        let outRate = sr / Double(factor)
        let maxFrames = min(file.length, AVAudioFramePosition(maxSeconds * sr))
        let chunk: AVAudioFrameCount = 1 << 16
        guard let buf = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: chunk) else { throw DetectError.unreadable }
        let channels = Int(file.processingFormat.channelCount)
        var out: [Float] = []
        out.reserveCapacity(Int(maxFrames) / factor + 1)
        var read: AVAudioFramePosition = 0
        var acc: Float = 0
        var accN = 0
        while read < maxFrames {
            do { try file.read(into: buf, frameCount: chunk) } catch { break }
            let n = Int(buf.frameLength)
            if n == 0 { break }
            guard let data = buf.floatChannelData else { break }
            for i in 0..<n {
                var s: Float = 0
                for c in 0..<channels { s += data[c][i] }
                acc += s / Float(channels)
                accN += 1
                if accN == factor { out.append(acc / Float(factor)); acc = 0; accN = 0 }
            }
            read += AVAudioFramePosition(n)
        }
        return (out, outRate)
    }

    // MARK: Chroma

    static func computeChroma(_ x: [Float], sr: Double) -> [Double] {
        let n = 8192
        let hop = 2048
        let fft = RealFFT(size: n)
        var mags = [Float](repeating: 0, count: n / 2)
        var binPC = [Int](repeating: -1, count: n / 2)
        var binW = [Float](repeating: 0, count: n / 2)
        for k in 1..<(n / 2) {
            let f = Double(k) * sr / Double(n)
            guard f >= 60, f <= 2200 else { continue }
            let midi = 69 + 12 * log2(f / 440)
            let nearest = midi.rounded()
            let dev = abs(midi - nearest) // 0..0.5 semitones
            binPC[k] = ((Int(nearest) % 12) + 12) % 12
            binW[k] = Float(max(0, 1 - dev * 1.6)) // favour bins close to pitch centres
        }
        var total = [Double](repeating: 0, count: 12)
        guard x.count > n else { return total }
        x.withUnsafeBufferPointer { xp in
            var start = 0
            while start + n <= x.count {
                fft.magnitudes(xp.baseAddress! + start, into: &mags)
                var frame = [Double](repeating: 0, count: 12)
                for k in 1..<(n / 2) where binPC[k] >= 0 {
                    let m = chromaMode == "log" ? logf(1 + 50 * mags[k]) : chromaMode == "lin" ? mags[k] : sqrtf(mags[k])
                    frame[binPC[k]] += Double(m * binW[k])
                }
                let s = frame.reduce(0, +)
                if s > 1e-6 { for i in 0..<12 { total[i] += frame[i] / s } }
                start += hop
            }
        }
        let mx = total.max() ?? 1
        return mx > 0 ? total.map { $0 / mx } : total
    }

    static func pearson(_ a: [Double], _ b: [Double]) -> Double {
        let n = Double(a.count)
        let ma = a.reduce(0, +) / n, mb = b.reduce(0, +) / n
        var num = 0.0, da = 0.0, db = 0.0
        for i in 0..<a.count {
            let x = a[i] - ma, y = b[i] - mb
            num += x * y; da += x * x; db += y * y
        }
        let d = sqrt(da * db)
        return d > 0 ? num / d : 0
    }

    static func matchKey(_ chroma: [Double]) -> (MusicalKey, Double, [(key: MusicalKey, score: Double)]) {
        var scores: [(key: MusicalKey, score: Double)] = []
        for root in 0..<12 {
            for mode in KeyMode.allCases {
                let prof = mode == .major ? majorProfile : minorProfile
                let rotated = (0..<12).map { prof[(($0 - root) % 12 + 12) % 12] }
                scores.append((MusicalKey(root: root, mode: mode), pearson(chroma, rotated)))
            }
        }
        scores.sort { $0.score > $1.score }
        let best = scores[0]
        let second = scores[1].score
        // confidence: blend of absolute correlation and margin over the runner-up
        let conf = max(0, min(1, best.score * 0.7 + (best.score - second) * 3))
        return (best.key, conf, Array(scores.prefix(5)))
    }

    // MARK: Tempo

    static func estimateBPM(_ x: [Float], sr: Double) -> Double? {
        let n = 1024
        let hop = 256
        guard x.count > n * 8 else { return nil }
        let fft = RealFFT(size: n)
        var mags = [Float](repeating: 0, count: n / 2)
        var prev = [Float](repeating: 0, count: n / 2)
        var env: [Float] = []
        env.reserveCapacity(x.count / hop)
        x.withUnsafeBufferPointer { xp in
            var start = 0
            while start + n <= x.count {
                fft.magnitudes(xp.baseAddress! + start, into: &mags)
                var flux: Float = 0
                for k in 2..<(n / 2) {
                    let v = logf(1 + 100 * mags[k])
                    let d = v - prev[k]
                    if d > 0 { flux += d }
                    prev[k] = v
                }
                env.append(flux)
                start += hop
            }
        }
        let fps = sr / Double(hop)
        // remove local mean, half-wave rectify
        let w = max(1, Int(fps * 0.5))
        var onset = [Float](repeating: 0, count: env.count)
        var running: Float = 0
        for i in 0..<env.count {
            running += env[i]
            if i >= w { running -= env[i - w] }
            let mean = running / Float(min(i + 1, w))
            onset[i] = max(0, env[i] - mean)
        }
        let minLag = Int(fps * 60 / 190), maxLag = Int(fps * 60 / 65)
        guard maxLag < onset.count / 2, minLag > 1 else { return nil }
        var best = 0.0, bestLag = 0
        var ac = [Double](repeating: 0, count: maxLag + 2)
        for lag in minLag...(maxLag + 1) {
            var s: Float = 0
            onset.withUnsafeBufferPointer { p in
                vDSP_dotpr(p.baseAddress!, 1, p.baseAddress! + lag, 1, &s, vDSP_Length(onset.count - lag))
            }
            ac[lag] = Double(s)
        }
        for lag in minLag...maxLag {
            let bpm = 60 * fps / Double(lag)
            // perceptual weighting centred ~115 BPM
            let wgt = exp(-0.5 * pow(log2(bpm / 115) / 0.9, 2))
            let v = ac[lag] * wgt
            if v > best { best = v; bestLag = lag }
        }
        guard bestLag > minLag, bestLag < maxLag else { return bestLag > 0 ? 60 * fps / Double(bestLag) : nil }
        // parabolic refinement
        let a = ac[bestLag - 1], b = ac[bestLag], c = ac[bestLag + 1]
        let denom = a - 2 * b + c
        let shift = denom != 0 ? 0.5 * (a - c) / denom : 0
        let lag = Double(bestLag) + max(-0.5, min(0.5, shift))
        return 60 * fps / lag
    }
}
