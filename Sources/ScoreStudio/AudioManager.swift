import Foundation
import AVFoundation
import Combine

struct MixLane {
    let url: URL
    let offset: Double
    let volume: Float
    var length: Double? = nil
    var fadeIn: Double = 0
    var fadeOut: Double = 0

    var cacheKey: String { "\(url.path)|\(length ?? -1)|\(fadeIn)|\(fadeOut)" }
}

/// Decodes a lane (trimmed + faded) into a PCM buffer ready to schedule.
enum LaneRenderer {
    static func buffer(for lane: MixLane) throws -> AVAudioPCMBuffer {
        let file = try AVAudioFile(forReading: lane.url)
        let fmt = file.processingFormat
        let sr = fmt.sampleRate
        let fileDur = Double(file.length) / sr
        let len = min(lane.length.map { $0 > 0 ? $0 : fileDur } ?? fileDur, fileDur)
        let frames = AVAudioFrameCount(max(1, len * sr))
        guard let buf = AVAudioPCMBuffer(pcmFormat: fmt, frameCapacity: frames) else {
            throw NSError(domain: "ScoreStudio", code: 2)
        }
        try file.read(into: buf, frameCount: frames)
        let n = Int(buf.frameLength)
        let fi = Int(lane.fadeIn * sr), fo = Int(lane.fadeOut * sr)
        if (fi > 0 || fo > 0), let data = buf.floatChannelData {
            for ch in 0..<Int(fmt.channelCount) {
                let p = data[ch]
                if fi > 0 {
                    for i in 0..<min(fi, n) { p[i] *= Float(i) / Float(fi) }
                }
                if fo > 0 {
                    let start = max(0, n - fo)
                    for i in start..<n { p[i] *= Float(n - i) / Float(fo) }
                }
            }
        }
        return buf
    }

    static func slice(_ src: AVAudioPCMBuffer, from frame: AVAudioFramePosition) -> AVAudioPCMBuffer? {
        let start = Int(frame)
        let total = Int(src.frameLength)
        guard start < total, let out = AVAudioPCMBuffer(pcmFormat: src.format, frameCapacity: AVAudioFrameCount(total - start)),
              let s = src.floatChannelData, let d = out.floatChannelData else { return nil }
        for ch in 0..<Int(src.format.channelCount) {
            memcpy(d[ch], s[ch] + start, (total - start) * MemoryLayout<Float>.size)
        }
        out.frameLength = AVAudioFrameCount(total - start)
        return out
    }
}

/// High-frequency time values live here so only progress views re-render at 30 fps.
@MainActor
final class PlaybackClock: ObservableObject {
    @Published var previewTime: Double = 0
    @Published var refTime: Double = 0
    @Published var stackTime: Double = 0
}

@MainActor
final class AudioManager: ObservableObject {
    static let shared = AudioManager()
    let clock = PlaybackClock()

    let engine = AVAudioEngine()

    // Preview
    private let previewNode = AVAudioPlayerNode()
    private var previewFile: AVAudioFile?
    private var previewFormat: AVAudioFormat?
    private var previewStartFrame: AVAudioFramePosition = 0
    private var previewToken = 0
    @Published private(set) var previewURL: URL?
    @Published private(set) var isPreviewPlaying = false
    private(set) var previewTime: Double {
        get { clock.previewTime }
        set { if abs(clock.previewTime - newValue) > 0.0001 { clock.previewTime = newValue } }
    }
    @Published private(set) var previewDuration: Double = 0
    @Published var loopPreview = false
    @Published var previewVolume: Float = 0.9 { didSet { previewNode.volume = previewVolume } }

    // Reference track
    private let refNode = AVAudioPlayerNode()
    private var refFile: AVAudioFile?
    private var refFormat: AVAudioFormat?
    private var refStartFrame: AVAudioFramePosition = 0
    private var refToken = 0
    @Published private(set) var refURL: URL?
    @Published private(set) var isRefPlaying = false
    private(set) var refTime: Double {
        get { clock.refTime }
        set { if abs(clock.refTime - newValue) > 0.0001 { clock.refTime = newValue } }
    }
    @Published private(set) var refDuration: Double = 0
    @Published var refVolume: Float = 0.6 { didSet { refNode.volume = refVolume } }

    // Stack
    private var stackNodes: [AVAudioPlayerNode] = []
    private var stackStartHost: UInt64 = 0
    private var stackFrom: Double = 0
    private var stackLength: Double = 0
    private var stackMinDuration: Double = 0
    private var stackLanesCache: [MixLane] = []
    @Published private(set) var isStackPlaying = false
    private(set) var stackTime: Double {
        get { clock.stackTime }
        set { if abs(clock.stackTime - newValue) > 0.0001 { clock.stackTime = newValue } }
    }
    @Published var loopStack = false

    // Video Player (synced 1:1 with Stack timeline)
    let videoPlayer = AVPlayer()
    @Published private(set) var hasVideoLoaded = false
    @Published var videoVolume: Float = 0.8 {
        didSet { videoPlayer.volume = videoMuted ? 0 : videoVolume }
    }
    @Published var videoMuted: Bool = false {
        didSet { videoPlayer.volume = videoMuted ? 0 : videoVolume }
    }
    @Published var syncVideoWithStack: Bool = true

    private var timer: Timer?

    private init() {
        engine.attach(previewNode)
        engine.attach(refNode)
        _ = engine.mainMixerNode
        engine.connect(previewNode, to: engine.mainMixerNode, format: nil)
        engine.connect(refNode, to: engine.mainMixerNode, format: nil)
        previewNode.volume = previewVolume
        refNode.volume = refVolume
        NotificationCenter.default.addObserver(forName: .AVAudioEngineConfigurationChange, object: engine, queue: .main) { [weak self] _ in
            Task { @MainActor in self?.handleConfigChange() }
        }
    }

    private func ensureRunning() {
        if !engine.isRunning {
            engine.prepare()
            try? engine.start()
        }
        startTimer()
    }

    private func handleConfigChange() {
        isPreviewPlaying = false
        isRefPlaying = false
        stopStack()
        try? engine.start()
    }

    // MARK: Preview

    func playPreview(url: URL, fromFraction: Double = 0) {
        previewToken += 1
        let token = previewToken
        previewNode.stop()
        guard let file = try? AVAudioFile(forReading: url) else { isPreviewPlaying = false; return }
        if previewFormat != file.processingFormat {
            engine.connect(previewNode, to: engine.mainMixerNode, format: file.processingFormat)
            previewFormat = file.processingFormat
        }
        ensureRunning()
        previewFile = file
        previewURL = url
        let sr = file.processingFormat.sampleRate
        previewDuration = Double(file.length) / sr
        let start = AVAudioFramePosition(max(0, min(0.999, fromFraction)) * Double(file.length))
        previewStartFrame = start
        let frames = AVAudioFrameCount(file.length - start)
        guard frames > 0 else { return }
        previewNode.scheduleSegment(file, startingFrame: start, frameCount: frames, at: nil,
                                    completionCallbackType: .dataPlayedBack) { [weak self] _ in
            Task { @MainActor in self?.previewFinished(token: token) }
        }
        previewNode.volume = previewVolume
        previewNode.play()
        previewTime = Double(start) / sr
        isPreviewPlaying = true
    }

    private func previewFinished(token: Int) {
        guard token == previewToken else { return }
        if loopPreview, let u = previewURL {
            playPreview(url: u)
        } else {
            isPreviewPlaying = false
            previewTime = 0
        }
    }

    func stopPreview() {
        previewToken += 1
        previewNode.stop()
        isPreviewPlaying = false
        previewTime = 0
    }

    func togglePreview(url: URL) {
        if isPreviewPlaying && previewURL == url { stopPreview() } else { playPreview(url: url) }
    }

    func seekPreview(fraction: Double) {
        guard let u = previewURL else { return }
        playPreview(url: u, fromFraction: fraction)
    }

    // MARK: Reference

    func loadReference(url: URL, autoplay: Bool = true) {
        refToken += 1
        refNode.stop()
        guard let file = try? AVAudioFile(forReading: url) else { return }
        refFile = file
        refURL = url
        refDuration = Double(file.length) / file.processingFormat.sampleRate
        refTime = 0
        isRefPlaying = false
        if autoplay { playReference(fromFraction: 0) }
    }

    func playReference(fromFraction: Double) {
        guard let file = refFile else { return }
        refToken += 1
        let token = refToken
        refNode.stop()
        if refFormat != file.processingFormat {
            engine.connect(refNode, to: engine.mainMixerNode, format: file.processingFormat)
            refFormat = file.processingFormat
        }
        ensureRunning()
        let start = AVAudioFramePosition(max(0, min(0.999, fromFraction)) * Double(file.length))
        refStartFrame = start
        let frames = AVAudioFrameCount(file.length - start)
        guard frames > 0 else { return }
        refNode.scheduleSegment(file, startingFrame: start, frameCount: frames, at: nil,
                                completionCallbackType: .dataPlayedBack) { [weak self] _ in
            Task { @MainActor in
                guard let self, token == self.refToken else { return }
                self.playReference(fromFraction: 0) // reference loops
            }
        }
        refNode.volume = refVolume
        refNode.play()
        isRefPlaying = true
    }

    func toggleReference() {
        if isRefPlaying {
            refToken += 1
            refNode.stop()
            isRefPlaying = false
        } else {
            let frac = refDuration > 0 ? refTime / refDuration : 0
            playReference(fromFraction: frac >= 0.999 ? 0 : frac)
        }
    }

    func seekReference(fraction: Double) {
        refTime = fraction * refDuration
        if isRefPlaying { playReference(fromFraction: fraction) }
    }

    func clearReference() {
        refToken += 1
        refNode.stop()
        refFile = nil
        refURL = nil
        isRefPlaying = false
        refTime = 0
        refDuration = 0
    }

    // MARK: Video sync

    func loadVideo(url: URL) {
        stopStack()
        let item = AVPlayerItem(asset: AVURLAsset(url: url))
        videoPlayer.replaceCurrentItem(with: item)
        videoPlayer.actionAtItemEnd = .pause
        videoPlayer.volume = videoMuted ? 0 : videoVolume
        hasVideoLoaded = true
        seekVideo(to: 0)
    }

    func clearVideo() {
        videoPlayer.pause()
        videoPlayer.replaceCurrentItem(with: nil)
        hasVideoLoaded = false
    }

    func seekVideo(to seconds: Double) {
        let clamped = max(0, seconds)
        if !isStackPlaying {
            stackTime = clamped
        }
        guard hasVideoLoaded else { return }
        let cm = CMTime(seconds: clamped, preferredTimescale: 600)
        videoPlayer.seek(to: cm, toleranceBefore: .zero, toleranceAfter: .zero)
    }

    // MARK: Stack

    func playStack(lanes: [MixLane], from: Double = 0, minDuration: Double = 0) {
        stopStack()
        guard !lanes.isEmpty || (hasVideoLoaded && minDuration > 0) else { return }
        ensureRunning()
        var length = 0.0
        for lane in lanes {
            guard let full = cachedBuffer(lane) else { continue }
            let sr = full.format.sampleRate
            let dur = Double(full.frameLength) / sr
            length = max(length, lane.offset + dur)
            let rel = lane.offset - from
            let buf: AVAudioPCMBuffer?
            var at: AVAudioTime? = nil
            if rel >= 0 {
                buf = full
                at = AVAudioTime(sampleTime: AVAudioFramePosition(rel * sr), atRate: sr)
            } else {
                buf = LaneRenderer.slice(full, from: AVAudioFramePosition(-rel * sr))
            }
            guard let b = buf else { continue }
            let node = AVAudioPlayerNode()
            engine.attach(node)
            engine.connect(node, to: engine.mainMixerNode, format: b.format)
            node.volume = lane.volume
            node.scheduleBuffer(b, at: at, options: [], completionHandler: nil)
            stackNodes.append(node)
        }
        stackLanesCache = lanes
        stackMinDuration = minDuration
        stackLength = max(length, minDuration)
        stackFrom = from
        let start = mach_absolute_time() + AVAudioTime.hostTime(forSeconds: 0.10)
        let t = AVAudioTime(hostTime: start)
        for n in stackNodes { n.play(at: t) }
        stackStartHost = start
        stackTime = from
        isStackPlaying = true

        if hasVideoLoaded && syncVideoWithStack {
            videoPlayer.volume = videoMuted ? 0 : videoVolume
            let cm = CMTime(seconds: max(0, from), preferredTimescale: 600)
            videoPlayer.seek(to: cm, toleranceBefore: .zero, toleranceAfter: .zero) { [weak self] _ in
                Task { @MainActor in
                    guard let self, self.isStackPlaying else { return }
                    self.videoPlayer.play()
                }
            }
        }
    }

    private var bufferCache: [String: AVAudioPCMBuffer] = [:]
    private var bufferCacheOrder: [String] = []

    private func cachedBuffer(_ lane: MixLane) -> AVAudioPCMBuffer? {
        if let b = bufferCache[lane.cacheKey] { return b }
        guard let b = try? LaneRenderer.buffer(for: lane) else { return nil }
        bufferCache[lane.cacheKey] = b
        bufferCacheOrder.append(lane.cacheKey)
        if bufferCacheOrder.count > 24 { bufferCache.removeValue(forKey: bufferCacheOrder.removeFirst()) }
        return b
    }

    func stopStack() {
        for n in stackNodes {
            n.stop()
            engine.detach(n)
        }
        stackNodes.removeAll()
        isStackPlaying = false
        if hasVideoLoaded {
            videoPlayer.pause()
        }
    }

    func stopAll() {
        stopPreview()
        stopStack()
        if isRefPlaying { toggleReference() }
    }

    // MARK: Timer

    private func startTimer() {
        guard timer == nil else { return }
        let t = Timer(timeInterval: 1.0 / 30.0, repeats: true) { [weak self] _ in
            Task { @MainActor in self?.tick() }
        }
        RunLoop.main.add(t, forMode: .common)
        timer = t
    }

    private func nodeSeconds(_ node: AVAudioPlayerNode) -> Double? {
        guard let nt = node.lastRenderTime, nt.isSampleTimeValid,
              let pt = node.playerTime(forNodeTime: nt) else { return nil }
        return Double(pt.sampleTime) / pt.sampleRate
    }

    private func tick() {
        if isPreviewPlaying, let f = previewFile, let s = nodeSeconds(previewNode) {
            let sr = f.processingFormat.sampleRate
            previewTime = min(previewDuration, max(0, s + Double(previewStartFrame) / sr))
        }
        if isRefPlaying, let f = refFile, let s = nodeSeconds(refNode) {
            let sr = f.processingFormat.sampleRate
            refTime = min(refDuration, max(0, s + Double(refStartFrame) / sr))
        }
        if isStackPlaying {
            let now = mach_absolute_time()
            if now > stackStartHost {
                stackTime = stackFrom + AVAudioTime.seconds(forHostTime: now - stackStartHost)
            }
            if hasVideoLoaded && syncVideoWithStack && videoPlayer.rate > 0 {
                let vt = CMTimeGetSeconds(videoPlayer.currentTime())
                if vt.isFinite && abs(vt - stackTime) > 0.22 && stackTime < stackLength - 0.15 {
                    let cm = CMTime(seconds: max(0, stackTime), preferredTimescale: 600)
                    videoPlayer.seek(to: cm, toleranceBefore: .zero, toleranceAfter: .zero)
                }
            }
            if stackTime >= stackLength + 0.05 {
                if loopStack {
                    playStack(lanes: stackLanesCache, from: 0, minDuration: stackMinDuration)
                } else {
                    stopStack()
                    stackTime = 0
                    if hasVideoLoaded && syncVideoWithStack {
                        seekVideo(to: 0)
                    }
                }
            }
        }
    }

    // MARK: Offline export

    nonisolated static func renderMix(lanes: [MixLane], to outURL: URL, sampleRate: Double = 48000,
                                      tail: Double = 0.5, progress: ((Double) -> Void)? = nil) throws {
        let engine = AVAudioEngine()
        let format = AVAudioFormat(standardFormatWithSampleRate: sampleRate, channels: 2)!
        try engine.enableManualRenderingMode(.offline, format: format, maximumFrameCount: 4096)

        let submix = AVAudioMixerNode()
        engine.attach(submix)
        let limiter = AVAudioUnitEffect(audioComponentDescription: AudioComponentDescription(
            componentType: kAudioUnitType_Effect, componentSubType: kAudioUnitSubType_PeakLimiter,
            componentManufacturer: kAudioUnitManufacturer_Apple, componentFlags: 0, componentFlagsMask: 0))
        engine.attach(limiter)
        engine.connect(submix, to: limiter, format: format)
        engine.connect(limiter, to: engine.mainMixerNode, format: format)

        var nodes: [AVAudioPlayerNode] = []
        var length = 0.0
        for lane in lanes {
            let buf = try LaneRenderer.buffer(for: lane)
            let sr = buf.format.sampleRate
            length = max(length, lane.offset + Double(buf.frameLength) / sr)
            let node = AVAudioPlayerNode()
            engine.attach(node)
            engine.connect(node, to: submix, format: buf.format)
            node.volume = lane.volume
            node.scheduleBuffer(buf, at: AVAudioTime(sampleTime: AVAudioFramePosition(max(0, lane.offset) * sr), atRate: sr),
                                options: [], completionHandler: nil)
            nodes.append(node)
        }
        try engine.start()
        nodes.forEach { $0.play() }

        let settings: [String: Any] = [
            AVFormatIDKey: kAudioFormatLinearPCM,
            AVSampleRateKey: sampleRate,
            AVNumberOfChannelsKey: 2,
            AVLinearPCMBitDepthKey: 24,
            AVLinearPCMIsFloatKey: false,
            AVLinearPCMIsBigEndianKey: false,
            AVLinearPCMIsNonInterleaved: false,
        ]
        if FileManager.default.fileExists(atPath: outURL.path) { try FileManager.default.removeItem(at: outURL) }
        let out = try AVAudioFile(forWriting: outURL, settings: settings, commonFormat: .pcmFormatFloat32, interleaved: false)
        let buffer = AVAudioPCMBuffer(pcmFormat: engine.manualRenderingFormat,
                                      frameCapacity: engine.manualRenderingMaximumFrameCount)!
        let total = AVAudioFramePosition((length + tail) * sampleRate)
        while engine.manualRenderingSampleTime < total {
            let remaining = total - engine.manualRenderingSampleTime
            let frames = min(AVAudioFrameCount(remaining), buffer.frameCapacity)
            let status = try engine.renderOffline(frames, to: buffer)
            switch status {
            case .success:
                try out.write(from: buffer)
                progress?(Double(engine.manualRenderingSampleTime) / Double(total))
            case .insufficientDataFromInputNode, .cannotDoInCurrentContext:
                continue
            case .error:
                throw NSError(domain: "ScoreStudio", code: 1, userInfo: [NSLocalizedDescriptionKey: "Render lỗi"])
            @unknown default:
                break
            }
        }
        nodes.forEach { $0.stop() }
        engine.stop()
    }

    /// Decode any readable audio file (e.g. an MP3 disguised as .wav) into a real 24-bit WAV.
    nonisolated static func convertToWav(src: URL, dst: URL) throws {
        let input = try AVAudioFile(forReading: src)
        let fmt = input.processingFormat
        let settings: [String: Any] = [
            AVFormatIDKey: kAudioFormatLinearPCM,
            AVSampleRateKey: fmt.sampleRate,
            AVNumberOfChannelsKey: fmt.channelCount,
            AVLinearPCMBitDepthKey: 24,
            AVLinearPCMIsFloatKey: false,
            AVLinearPCMIsBigEndianKey: false,
            AVLinearPCMIsNonInterleaved: false,
        ]
        let out = try AVAudioFile(forWriting: dst, settings: settings, commonFormat: .pcmFormatFloat32, interleaved: false)
        let buf = AVAudioPCMBuffer(pcmFormat: fmt, frameCapacity: 65536)!
        while input.framePosition < input.length {
            try input.read(into: buf)
            if buf.frameLength == 0 { break }
            try out.write(from: buf)
        }
    }
}
