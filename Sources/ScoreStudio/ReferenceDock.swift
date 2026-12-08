import SwiftUI
import UniformTypeIdentifiers

struct ReferenceDock: View {
    @EnvironmentObject var store: LibraryStore
    @EnvironmentObject var audio: AudioManager
    @State private var targeted = false

    var body: some View {
        Group {
            if let url = audio.refURL {
                loaded(url)
            } else {
                empty
            }
        }
        .frame(height: 74)
        .background(targeted ? Theme.accent.opacity(0.12) : Color.black.opacity(0.18))
        .dropDestination(for: URL.self) { urls, _ in
            guard let u = urls.first else { return false }
            if store.item(forURL: u) != nil { return false }
            store.loadReference(u)
            return true
        } isTargeted: { targeted = $0 }
    }

    private var empty: some View {
        HStack(spacing: 14) {
            Image(systemName: "waveform.badge.magnifyingglass")
                .font(.system(size: 24))
                .foregroundStyle(Theme.accent)
            VStack(alignment: .leading, spacing: 2) {
                Text("Thả bài nhạc nền vào đây").font(.callout.weight(.semibold))
                Text("App tự dò tông (key) + BPM rồi đổi toàn bộ thư viện sang đúng tông đó. Nhạc tham chiếu phát song song để bạn nghe thử SFX chồng lên.")
                    .font(.caption).foregroundStyle(.secondary).lineLimit(2)
            }
            Spacer()
            Button("Chọn file…") { store.openReferencePanel() }
        }
        .padding(.horizontal, 16)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .padding(.horizontal, 6)
        .overlay(
            RoundedRectangle(cornerRadius: 10)
                .strokeBorder(Theme.accent.opacity(targeted ? 0.9 : 0.35), style: StrokeStyle(lineWidth: 1.2, dash: [6, 5]))
                .padding(8)
        )
    }

    private func loaded(_ url: URL) -> some View {
        HStack(spacing: 12) {
            Button { audio.toggleReference() } label: {
                Image(systemName: audio.isRefPlaying ? "pause.circle.fill" : "play.circle.fill")
                    .font(.system(size: 32))
                    .foregroundStyle(Theme.accent)
            }
            .buttonStyle(.plain)
            .help("Phát/dừng bài tham chiếu (⌥⌘P)")

            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 6) {
                    Text("THAM CHIẾU").font(.system(size: 9, weight: .bold)).foregroundStyle(.secondary).tracking(0.8)
                    Text(url.deletingPathExtension().lastPathComponent).font(.caption.weight(.semibold)).lineLimit(1)
                }
                RefWaveform(url: url)
                    .frame(height: 30)
            }
            .frame(minWidth: 200)

            analysisView
                .frame(width: 300, alignment: .leading)

            VStack(spacing: 2) {
                Image(systemName: "speaker.wave.2.fill").font(.caption).foregroundStyle(.secondary)
                Slider(value: $audio.refVolume, in: 0...1).frame(width: 80).controlSize(.mini)
            }
            Button { store.clearReference() } label: {
                Image(systemName: "xmark.circle.fill").foregroundStyle(.secondary)
            }
            .buttonStyle(.plain)
            .help("Bỏ bài tham chiếu")
        }
        .padding(.horizontal, 16)
    }

    @ViewBuilder
    private var analysisView: some View {
        if store.isAnalyzing {
            HStack(spacing: 8) {
                ProgressView().controlSize(.small)
                Text("Đang dò tông & BPM…").font(.caption).foregroundStyle(.secondary)
            }
        } else if let err = store.analysisError {
            Label(err, systemImage: "exclamationmark.triangle.fill").font(.caption).foregroundStyle(.orange)
        } else if let a = store.referenceAnalysis {
            HStack(spacing: 10) {
                VStack(alignment: .leading, spacing: 1) {
                    HStack(alignment: .firstTextBaseline, spacing: 4) {
                        Text(a.key.shortName).font(.system(size: 20, weight: .heavy, design: .rounded)).foregroundStyle(Theme.accent)
                        Text(a.key.camelot).font(.caption2.monospaced()).foregroundStyle(.secondary)
                    }
                    Text("tin cậy \(Int(a.confidence * 100))%").font(.caption2).foregroundStyle(.secondary)
                }
                if let bpm = a.bpm {
                    VStack(alignment: .leading, spacing: 1) {
                        Text("\(Int(bpm.rounded()))").font(.system(size: 18, weight: .bold, design: .rounded))
                        Text("BPM (ước tính)").font(.caption2).foregroundStyle(.secondary)
                    }
                }
                Menu {
                    Section("Tông có thể") {
                        ForEach(Array(a.candidates.enumerated()), id: \.offset) { _, c in
                            Button("\(c.key.name) · \(c.key.camelot) – \(Int(max(0, c.score) * 100))") { store.projectKey = c.key }
                        }
                    }
                    if let bpm = a.bpm {
                        Section("Lưới Stack") {
                            Button("Đặt lưới Stack = \(Int(bpm.rounded())) BPM") { store.stackGridBPM = Int(bpm.rounded()) }
                        }
                    }
                } label: {
                    Image(systemName: "list.bullet")
                }
                .menuStyle(.button)
                .fixedSize()
                .help("Các tông khác có thể đúng")
                if store.projectKey != a.key {
                    Button("Áp dụng") { store.projectKey = a.key }.controlSize(.small).buttonStyle(.borderedProminent)
                }
            }
        }
    }
}

private struct RefWaveform: View {
    let url: URL
    @EnvironmentObject var audio: AudioManager
    @EnvironmentObject var clock: PlaybackClock
    var body: some View {
        GeometryReader { geo in
            AsyncWaveform(url: url, progress: audio.refDuration > 0 ? clock.refTime / audio.refDuration : nil,
                          color: Theme.accent, baseOpacity: 0.3, barWidth: 1.5, gap: 1)
                .contentShape(Rectangle())
                .gesture(DragGesture(minimumDistance: 0).onEnded { v in
                    audio.seekReference(fraction: max(0, min(1, v.location.x / geo.size.width)))
                })
        }
    }
}
