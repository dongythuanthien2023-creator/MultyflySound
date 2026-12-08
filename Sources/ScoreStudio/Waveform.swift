import Foundation
import AVFoundation
import Accelerate

/// Computes and caches waveform peaks (memory + disk).
final class WaveformCache: @unchecked Sendable {
    static let shared = WaveformCache()
    static let resolution = 600

    private let queue: OperationQueue = {
        let q = OperationQueue()
        q.maxConcurrentOperationCount = 3
        q.qualityOfService = .userInitiated
        return q
    }()
    private let lock = NSLock()
    private var mem: [URL: [Float]] = [:]
    private let diskDir: URL

    init() {
        let base = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first!
        diskDir = base.appendingPathComponent("ScoreStudio/waveforms", isDirectory: true)
        try? FileManager.default.createDirectory(at: diskDir, withIntermediateDirectories: true)
    }

    func cached(_ url: URL) -> [Float]? {
        lock.lock(); defer { lock.unlock() }
        return mem[url]
    }

    func peaks(for url: URL) async -> [Float] {
        if let c = cached(url) { return c }
        return await withCheckedContinuation { cont in
            queue.addOperation { [self] in
                if let c = self.cached(url) { cont.resume(returning: c); return }
                let p = self.loadDisk(url) ?? {
                    let computed = WaveformCache.compute(url: url, buckets: WaveformCache.resolution)
                    self.saveDisk(url, computed)
                    return computed
                }()
                self.lock.lock(); self.mem[url] = p; self.lock.unlock()
                cont.resume(returning: p)
            }
        }
    }

    private func diskURL(_ url: URL) -> URL {
        let attrs = try? FileManager.default.attributesOfItem(atPath: url.path)
        let size = (attrs?[.size] as? NSNumber)?.int64Value ?? 0
        let key = "\(url.path)|\(size)"
        return diskDir.appendingPathComponent(String(format: "%016llx.peaks", fnv1a(key)))
    }

    private func loadDisk(_ url: URL) -> [Float]? {
        guard let data = try? Data(contentsOf: diskURL(url)), data.count == WaveformCache.resolution * 4 else { return nil }
        return data.withUnsafeBytes { Array($0.bindMemory(to: Float.self)) }
    }

    private func saveDisk(_ url: URL, _ peaks: [Float]) {
        guard peaks.count == WaveformCache.resolution else { return }
        let data = peaks.withUnsafeBufferPointer { Data(buffer: $0) }
        try? data.write(to: diskURL(url))
    }

    static func compute(url: URL, buckets: Int) -> [Float] {
        guard let file = try? AVAudioFile(forReading: url) else { return [] }
        let total = file.length
        guard total > 0 else { return [] }
        let chunk: AVAudioFrameCount = 65536
        guard let buf = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: chunk) else { return [] }
        var peaks = [Float](repeating: 0, count: buckets)
        let fpb = max(1.0, Double(total) / Double(buckets))
        var pos: Int64 = 0
        let channels = Int(file.processingFormat.channelCount)
        while pos < total {
            do { try file.read(into: buf, frameCount: chunk) } catch { break }
            let n = Int(buf.frameLength)
            if n == 0 { break }
            guard let data = buf.floatChannelData else { break }
            for ch in 0..<channels {
                let p = data[ch]
                var i = 0
                while i < n {
                    let g = Double(pos + Int64(i))
                    let b = min(buckets - 1, Int(g / fpb))
                    let bucketEnd = Int64(Double(b + 1) * fpb)
                    let segEnd = min(n, max(i + 1, Int(bucketEnd - pos)))
                    let len = segEnd - i
                    var m: Float = 0
                    vDSP_maxmgv(p + i, 1, &m, vDSP_Length(len))
                    if m > peaks[b] { peaks[b] = m }
                    i = segEnd
                }
            }
            pos += Int64(n)
        }
        return peaks
    }
}

func fnv1a(_ s: String) -> UInt64 {
    var h: UInt64 = 0xcbf29ce484222325
    for b in s.utf8 { h ^= UInt64(b); h = h &* 0x100000001b3 }
    return h
}

// MARK: - FFT helper

final class RealFFT {
    let n: Int
    private let log2n: vDSP_Length
    private let setup: FFTSetup
    private var real: [Float]
    private var imag: [Float]
    private var window: [Float]
    private var windowed: [Float]

    init(size: Int) {
        n = size
        log2n = vDSP_Length(log2(Double(size)))
        setup = vDSP_create_fftsetup(log2n, FFTRadix(kFFTRadix2))!
        real = [Float](repeating: 0, count: size / 2)
        imag = [Float](repeating: 0, count: size / 2)
        window = [Float](repeating: 0, count: size)
        windowed = [Float](repeating: 0, count: size)
        vDSP_hann_window(&window, vDSP_Length(size), Int32(vDSP_HANN_NORM))
    }

    deinit { vDSP_destroy_fftsetup(setup) }

    /// Returns magnitude spectrum (n/2 bins) of samples[start ..< start+n].
    func magnitudes(_ samples: UnsafePointer<Float>, into out: inout [Float]) {
        vDSP_vmul(samples, 1, window, 1, &windowed, 1, vDSP_Length(n))
        let half = n / 2
        real.withUnsafeMutableBufferPointer { rp in
            imag.withUnsafeMutableBufferPointer { ip in
                var split = DSPSplitComplex(realp: rp.baseAddress!, imagp: ip.baseAddress!)
                windowed.withUnsafeBufferPointer { wp in
                    wp.baseAddress!.withMemoryRebound(to: DSPComplex.self, capacity: half) { cp in
                        vDSP_ctoz(cp, 2, &split, 1, vDSP_Length(half))
                    }
                }
                vDSP_fft_zrip(setup, &split, 1, log2n, FFTDirection(FFT_FORWARD))
                if out.count != half { out = [Float](repeating: 0, count: half) }
                out.withUnsafeMutableBufferPointer { op in
                    vDSP_zvabs(&split, 1, op.baseAddress!, 1, vDSP_Length(half))
                }
            }
        }
    }
}
