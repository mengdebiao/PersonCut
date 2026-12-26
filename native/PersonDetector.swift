import Foundation
import CoreGraphics
import ImageIO
import Vision
import Darwin

// A bounded RGB24 -> NDJSON bridge. Every decoded frame emits an observation,
// including negatives; errors never masquerade as an empty room.
struct Box: Encodable {
    let x: Double
    let y: Double
    let width: Double
    let height: Double
    let confidence: Double
}

struct Observation: Encodable {
    let frame: Int
    let time: Double
    let confidence: Double
    let boxes: [Box]
}

enum DetectorError: Error, CustomStringConvertible {
    case arguments(String)
    case truncatedFrame(Int, Int)
    case image(String)

    var description: String {
        switch self {
        case .arguments(let message): return message
        case .truncatedFrame(let got, let expected):
            return "Truncated RGB24 frame: received \(got) bytes, expected \(expected)."
        case .image(let message): return message
        }
    }
}

struct Options {
    var width = 640
    var height = 360
    var fps = 2.0
    var imagePath: String?

    init(_ arguments: [String]) throws {
        var cursor = 0
        while cursor < arguments.count {
            let key = arguments[cursor]
            guard cursor + 1 < arguments.count else {
                throw DetectorError.arguments("Missing value for \(key).")
            }
            let value = arguments[cursor + 1]
            switch key {
            case "--width":
                guard let number = Int(value), (1...4096).contains(number) else {
                    throw DetectorError.arguments("Width must be an integer in 1...4096.")
                }
                width = number
            case "--height":
                guard let number = Int(value), (1...4096).contains(number) else {
                    throw DetectorError.arguments("Height must be an integer in 1...4096.")
                }
                height = number
            case "--fps":
                guard let number = Double(value), number.isFinite, (0.1...30).contains(number) else {
                    throw DetectorError.arguments("FPS must be finite and in 0.1...30.")
                }
                fps = number
            case "--image": imagePath = value
            default: throw DetectorError.arguments("Unknown option: \(key).")
            }
            cursor += 2
        }
    }
}

func detect(_ image: CGImage, frame: Int, fps: Double) throws -> Observation {
    let fullBody = VNDetectHumanRectanglesRequest()
    fullBody.upperBodyOnly = false
    let upperBody = VNDetectHumanRectanglesRequest()
    upperBody.upperBodyOnly = true
    let revision = VNDetectHumanRectanglesRequest.supportedRevisions.max()
        ?? VNDetectHumanRectanglesRequest.defaultRevision
    fullBody.revision = revision
    upperBody.revision = revision
    try VNImageRequestHandler(cgImage: image, orientation: .up).perform([fullBody, upperBody])
    let detections = (fullBody.results ?? []) + (upperBody.results ?? [])
    let boxes = detections.compactMap { item -> Box? in
        let rect = item.boundingBox.intersection(CGRect(x: 0, y: 0, width: 1, height: 1))
        guard !rect.isNull, !rect.isEmpty else { return nil }
        return Box(x: rect.minX, y: rect.minY, width: rect.width,
                   height: rect.height, confidence: Double(item.confidence))
    }
    return Observation(frame: frame, time: Double(frame) / fps,
                       confidence: boxes.map(\.confidence).max() ?? 0, boxes: boxes)
}

func makeImage(_ bytes: Data, width: Int, height: Int) throws -> CGImage {
    guard let provider = CGDataProvider(data: bytes as CFData),
          let colorSpace = CGColorSpace(name: CGColorSpace.sRGB),
          let image = CGImage(width: width, height: height,
                              bitsPerComponent: 8, bitsPerPixel: 24,
                              bytesPerRow: width * 3, space: colorSpace,
                              bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.none.rawValue),
                              provider: provider, decode: nil,
                              shouldInterpolate: false, intent: .defaultIntent) else {
        throw DetectorError.image("Could not construct an RGB24 image.")
    }
    return image
}

func write(_ observation: Observation, encoder: JSONEncoder) throws {
    var bytes = try encoder.encode(observation)
    bytes.append(0x0A)
    try FileHandle.standardOutput.write(contentsOf: bytes)
}

func run() throws {
    let options = try Options(Array(CommandLine.arguments.dropFirst()))
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.sortedKeys]
    if let path = options.imagePath {
        guard let source = CGImageSourceCreateWithURL(URL(fileURLWithPath: path) as CFURL, nil),
              let image = CGImageSourceCreateImageAtIndex(source, 0, nil) else {
            throw DetectorError.image("Cannot read image at \(path).")
        }
        try write(detect(image, frame: 0, fps: options.fps), encoder: encoder)
        return
    }
    let frameSize = options.width * options.height * 3
    var frame = 0
    while true {
        var bytes = Data()
        bytes.reserveCapacity(frameSize)
        while bytes.count < frameSize {
            let next = try FileHandle.standardInput.read(upToCount: frameSize - bytes.count) ?? Data()
            if next.isEmpty { break }
            bytes.append(next)
        }
        if bytes.isEmpty { break }
        guard bytes.count == frameSize else {
            throw DetectorError.truncatedFrame(bytes.count, frameSize)
        }
        try autoreleasepool {
            let image = try makeImage(bytes, width: options.width, height: options.height)
            try write(detect(image, frame: frame, fps: options.fps), encoder: encoder)
        }
        frame += 1
    }
}

do {
    try run()
} catch {
    let message = "personcut-detector: \(error)\n"
    try? FileHandle.standardError.write(contentsOf: Data(message.utf8))
    exit(1)
}
