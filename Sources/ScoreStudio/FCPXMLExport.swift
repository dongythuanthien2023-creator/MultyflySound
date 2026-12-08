import Foundation
import AVFoundation

/// Exports the Stack as an FCPXML 1.9 project: every layer becomes a connected audio clip on its own lane,
/// pointing at the original WAV files (no copies). Opens in Final Cut Pro and DaVinci Resolve.
enum FCPXMLExporter {
    struct Clip {
        let url: URL
        let name: String
        let offset: Double
        let length: Double      // seconds played
        let fileDuration: Double
        let volume: Float
        let fadeIn: Double
        let fadeOut: Double
    }

    private static let timebase = 48000

    private static func t(_ seconds: Double) -> String {
        "\(Int((max(0, seconds) * Double(timebase)).rounded()))/\(timebase)s"
    }

    private static func esc(_ s: String) -> String {
        s.replacingOccurrences(of: "&", with: "&amp;")
            .replacingOccurrences(of: "<", with: "&lt;")
            .replacingOccurrences(of: ">", with: "&gt;")
            .replacingOccurrences(of: "\"", with: "&quot;")
    }

    struct VideoSpine {
        let url: URL
        let duration: Double
        let width: Int
        let height: Int
        let fps: Double
        let hasAudio: Bool
        let volume: Float
    }

    static func build(projectName: String, clips: [Clip], bpm: Int, video: VideoSpine? = nil) -> String {
        let clipsEnd = clips.map { $0.offset + $0.length }.max() ?? 1
        let total = max(1, max(clipsEnd, video?.duration ?? 0))
        var assetIDs: [URL: String] = [:]
        var assetXML = ""

        var videoAssetID: String? = nil
        if let v = video {
            let vid = "v1"
            videoAssetID = vid
            let hasAud = v.hasAudio ? "1" : "0"
            assetXML += "    <asset id=\"\(vid)\" name=\"\(esc(v.url.deletingPathExtension().lastPathComponent))\" start=\"0s\" duration=\"\(t(v.duration))\" hasVideo=\"1\" hasAudio=\"\(hasAud)\" format=\"r1\" src=\"\(esc(v.url.absoluteString))\"/>\n"
        }

        for c in clips where assetIDs[c.url] == nil {
            let id = "a\(assetIDs.count + 1)"
            assetIDs[c.url] = id
            var ch = 2
            var rate = 48000
            if let f = try? AVAudioFile(forReading: c.url) {
                ch = max(1, Int(f.fileFormat.channelCount))
                rate = Int(f.fileFormat.sampleRate)
            }
            assetXML += "    <asset id=\"\(id)\" name=\"\(esc(c.url.deletingPathExtension().lastPathComponent))\" start=\"0s\" duration=\"\(t(c.fileDuration))\" hasAudio=\"1\" audioSources=\"1\" audioChannels=\"\(ch)\" audioRate=\"\(rate)\" src=\"\(esc(c.url.absoluteString))\"/>\n"
        }

        var clipXML = ""
        for (i, c) in clips.enumerated() {
            let db = c.volume <= 0.0001 ? -96.0 : max(-96.0, 20.0 * log10(Double(c.volume)))
            clipXML += "          <asset-clip ref=\"\(assetIDs[c.url] ?? "a1")\" lane=\"\(i + 1)\" offset=\"\(t(c.offset))\" name=\"\(esc(c.name))\" start=\"0s\" duration=\"\(t(c.length))\" tcFormat=\"NDF\">\n"
            clipXML += "            <adjust-volume amount=\"\(String(format: "%.2f", db))dB\">\n"
            if c.fadeIn > 0.01 || c.fadeOut > 0.01 {
                clipXML += "              <param name=\"amount\">\n"
                if c.fadeIn > 0.01 { clipXML += "                <fadeIn type=\"easeIn\" duration=\"\(t(min(c.fadeIn, c.length)))\"/>\n" }
                if c.fadeOut > 0.01 { clipXML += "                <fadeOut type=\"easeOut\" duration=\"\(t(min(c.fadeOut, c.length)))\"/>\n" }
                clipXML += "              </param>\n"
            }
            clipXML += "            </adjust-volume>\n"
            clipXML += "          </asset-clip>\n"
        }

        let w = video?.width ?? 1920
        let h = video?.height ?? 1080
        let fpsInt = max(1, Int((video?.fps ?? 25).rounded()))
        let spineInner: String
        if let v = video, let vid = videoAssetID {
            let vdb = v.volume <= 0.0001 ? -96.0 : max(-96.0, 20.0 * log10(Double(v.volume)))
            spineInner = """
                    <asset-clip ref="\(vid)" offset="0s" name="\(esc(v.url.lastPathComponent))" start="0s" duration="\(t(total))" tcFormat="NDF">
                      <adjust-volume amount="\(String(format: "%.2f", vdb))dB"/>
        \(clipXML)            </asset-clip>
        """
        } else {
            spineInner = """
                    <gap name="TNDP x FCXPVN x Multiplysound · \(bpm) BPM" offset="0s" start="0s" duration="\(t(total))">
        \(clipXML)            </gap>
        """
        }

        return """
        <?xml version="1.0" encoding="UTF-8"?>
        <!DOCTYPE fcpxml>
        <fcpxml version="1.9">
          <resources>
            <format id="r1" name="FFVideoFormat\(h)p\(fpsInt)" frameDuration="1/\(fpsInt)s" width="\(w)" height="\(h)" colorSpace="1-1-1 (Rec. 709)"/>
        \(assetXML)  </resources>
          <library>
            <event name="TNDP x FCXPVN x Multiplysound">
              <project name="\(esc(projectName))">
                <sequence format="r1" duration="\(t(total))" tcStart="0s" tcFormat="NDF" audioLayout="stereo" audioRate="48k">
                  <spine>
        \(spineInner)
                  </spine>
                </sequence>
              </project>
            </event>
          </library>
        </fcpxml>
        """
    }
}
