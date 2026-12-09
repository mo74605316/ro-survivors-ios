import Compression
import Foundation

/// Pure Swift ZIP extractor (STORED & DEFLATED via Apple's built-in Compression framework).
/// Zero third-party dependencies, with Zip-Slip path traversal protection.
enum ZipExtractorError: LocalizedError {
    case emptyArchive
    case invalidEOCD
    case truncatedArchive
    case invalidCentralDirectory
    case invalidLocalHeader(String)
    case unsupportedCompression(UInt16, String)
    case unsafePath(String)
    case decompressionFailed(String)
    case sizeMismatch(entry: String, expected: Int, actual: Int)

    var errorDescription: String? {
        switch self {
        case .emptyArchive:
            return "ZIP 檔案為空"
        case .invalidEOCD:
            return "無法解析 ZIP 目錄尾端（檔案可能未傳輸完整或已損毀）"
        case .truncatedArchive:
            return "ZIP 檔案內容截斷"
        case .invalidCentralDirectory:
            return "ZIP 中央目錄結構損毀"
        case .invalidLocalHeader(let name):
            return "無法解析檔頭：\(name)"
        case .unsupportedCompression(let method, let name):
            return "不支援的壓縮方式 (\(method))：\(name)"
        case .unsafePath(let name):
            return "偵測到不安全的路徑（Zip-Slip 防護）：\(name)"
        case .decompressionFailed(let name):
            return "解壓縮失敗：\(name)"
        case .sizeMismatch(let entry, let expected, let actual):
            return "檔案解壓大小不符：\(entry)（預期 \(expected) B，實際 \(actual) B）"
        }
    }
}

enum ZipExtractor {
    private static let eocdSignature: UInt32 = 0x0605_4b50
    private static let cdSignature: UInt32 = 0x0201_4b50
    private static let lfhSignature: UInt32 = 0x0403_4b50

    /// Extracts all entries in `zipURL` into `destinationURL`.
    /// Returns the list of extracted relative POSIX file paths.
    @discardableResult
    static func extract(zipURL: URL, to destinationURL: URL) throws -> [String] {
        let archiveData = try Data(contentsOf: zipURL, options: .mappedIfSafe)
        guard archiveData.count >= 22 else {
            throw ZipExtractorError.emptyArchive
        }

        let fm = FileManager.default
        try fm.createDirectory(at: destinationURL, withIntermediateDirectories: true)
        let destCanonical = destinationURL.standardizedFileURL.path

        // 1. Locate End of Central Directory (EOCD)
        guard let eocdOffset = findEOCDOffset(in: archiveData) else {
            throw ZipExtractorError.invalidEOCD
        }

        let entryCount = Int(readUInt16(archiveData, at: eocdOffset + 10))
        let cdSize = Int(readUInt32(archiveData, at: eocdOffset + 12))
        let cdOffset = Int(readUInt32(archiveData, at: eocdOffset + 16))

        guard cdOffset >= 0, cdSize >= 0, cdOffset + cdSize <= archiveData.count else {
            throw ZipExtractorError.truncatedArchive
        }

        var extractedFiles: [String] = []
        var cursor = cdOffset

        // 2. Iterate Central Directory entries
        for _ in 0..<entryCount {
            guard cursor + 46 <= archiveData.count else {
                throw ZipExtractorError.invalidCentralDirectory
            }
            guard readUInt32(archiveData, at: cursor) == cdSignature else {
                throw ZipExtractorError.invalidCentralDirectory
            }

            let compressionMethod = readUInt16(archiveData, at: cursor + 10)
            let compressedSize = Int(readUInt32(archiveData, at: cursor + 20))
            let uncompressedSize = Int(readUInt32(archiveData, at: cursor + 24))
            let nameLen = Int(readUInt16(archiveData, at: cursor + 28))
            let extraLen = Int(readUInt16(archiveData, at: cursor + 30))
            let commentLen = Int(readUInt16(archiveData, at: cursor + 32))
            let localHeaderOffset = Int(readUInt32(archiveData, at: cursor + 42))

            let nameStart = cursor + 46
            let nameEnd = nameStart + nameLen
            guard nameEnd + extraLen + commentLen <= archiveData.count else {
                throw ZipExtractorError.truncatedArchive
            }

            let rawNameData = archiveData.subdata(in: nameStart..<nameEnd)
            let rawName = String(data: rawNameData, encoding: .utf8)
                ?? String(data: rawNameData, encoding: .isoLatin1)
                ?? ""

            cursor = nameEnd + extraLen + commentLen

            // Normalize separators & guard against Zip-Slip
            let normalized = rawName.replacingOccurrences(of: "\\", with: "/")
            if normalized.isEmpty {
                continue
            }

            let isDirectory = normalized.hasSuffix("/")
            let cleanRelative = isDirectory ? String(normalized.dropLast()) : normalized

            guard isSafeRelativePath(cleanRelative) else {
                throw ZipExtractorError.unsafePath(rawName)
            }

            let targetURL = destinationURL.appendingPathComponent(cleanRelative).standardizedFileURL
            guard targetURL.path == destCanonical || targetURL.path.hasPrefix(destCanonical + "/") else {
                throw ZipExtractorError.unsafePath(rawName)
            }

            if isDirectory {
                try fm.createDirectory(at: targetURL, withIntermediateDirectories: true)
                continue
            }

            // 3. Parse Local File Header to locate exact payload slice
            guard localHeaderOffset >= 0, localHeaderOffset + 30 <= archiveData.count else {
                throw ZipExtractorError.invalidLocalHeader(cleanRelative)
            }
            guard readUInt32(archiveData, at: localHeaderOffset) == lfhSignature else {
                throw ZipExtractorError.invalidLocalHeader(cleanRelative)
            }

            let localNameLen = Int(readUInt16(archiveData, at: localHeaderOffset + 26))
            let localExtraLen = Int(readUInt16(archiveData, at: localHeaderOffset + 28))
            let payloadStart = localHeaderOffset + 30 + localNameLen + localExtraLen
            let payloadEnd = payloadStart + compressedSize

            guard payloadStart >= 0, payloadEnd <= archiveData.count else {
                throw ZipExtractorError.truncatedArchive
            }

            let outputData: Data
            if uncompressedSize == 0 {
                outputData = Data()
            } else if compressionMethod == 0 {
                // STORED
                outputData = archiveData.subdata(in: payloadStart..<payloadEnd)
            } else if compressionMethod == 8 {
                // DEFLATED (raw RFC 1951 DEFLATE = Apple Compression's COMPRESSION_ZLIB)
                let compressedSlice = archiveData.subdata(in: payloadStart..<payloadEnd)
                outputData = try inflateRawDeflate(compressedSlice, expectedSize: uncompressedSize, entryName: cleanRelative)
            } else {
                throw ZipExtractorError.unsupportedCompression(compressionMethod, cleanRelative)
            }

            guard outputData.count == uncompressedSize else {
                throw ZipExtractorError.sizeMismatch(entry: cleanRelative, expected: uncompressedSize, actual: outputData.count)
            }

            try fm.createDirectory(at: targetURL.deletingLastPathComponent(), withIntermediateDirectories: true)
            try outputData.write(to: targetURL, options: .atomic)
            extractedFiles.append(cleanRelative)
        }

        return extractedFiles
    }

    private static func findEOCDOffset(in data: Data) -> Int? {
        let minOffset = max(0, data.count - 22 - 65_535)
        var offset = data.count - 22
        while offset >= minOffset {
            if readUInt32(data, at: offset) == eocdSignature {
                let commentLen = Int(readUInt16(data, at: offset + 20))
                if offset + 22 + commentLen == data.count {
                    return offset
                }
            }
            offset -= 1
        }
        return nil
    }

    private static func isSafeRelativePath(_ path: String) -> Bool {
        if path.isEmpty || path.hasPrefix("/") || path.contains("\0") {
            return false
        }
        let components = path.split(separator: "/", omittingEmptySubsequences: false)
        for comp in components {
            if comp.isEmpty || comp == "." || comp == ".." {
                return false
            }
        }
        return true
    }

    private static func inflateRawDeflate(_ compressed: Data, expectedSize: Int, entryName: String) throws -> Data {
        let streamPtr = UnsafeMutablePointer<compression_stream>.allocate(capacity: 1)
        defer { streamPtr.deallocate() }

        let initStatus = compression_stream_init(streamPtr, COMPRESSION_STREAM_DECODE, COMPRESSION_ZLIB)
        guard initStatus != COMPRESSION_STATUS_ERROR else {
            throw ZipExtractorError.decompressionFailed(entryName)
        }
        defer { compression_stream_destroy(streamPtr) }

        let chunkSize = 65_536
        let dstBuffer = UnsafeMutablePointer<UInt8>.allocate(capacity: chunkSize)
        defer { dstBuffer.deallocate() }

        var result = Data()
        result.reserveCapacity(max(expectedSize, 0))

        try compressed.withUnsafeBytes { rawBuf in
            guard let baseAddr = rawBuf.bindMemory(to: UInt8.self).baseAddress else {
                throw ZipExtractorError.decompressionFailed(entryName)
            }

            streamPtr.pointee.src_ptr = baseAddr
            streamPtr.pointee.src_size = compressed.count

            while true {
                streamPtr.pointee.dst_ptr = dstBuffer
                streamPtr.pointee.dst_size = chunkSize

                let status = compression_stream_process(streamPtr, Int32(COMPRESSION_STREAM_FINALIZE.rawValue))
                let produced = chunkSize - streamPtr.pointee.dst_size
                if produced > 0 {
                    result.append(dstBuffer, count: produced)
                }

                if status == COMPRESSION_STATUS_END {
                    break
                } else if status == COMPRESSION_STATUS_ERROR {
                    throw ZipExtractorError.decompressionFailed(entryName)
                } else if produced == 0 && streamPtr.pointee.src_size == 0 {
                    throw ZipExtractorError.decompressionFailed(entryName)
                }
            }
        }

        return result
    }

    private static func readUInt16(_ data: Data, at offset: Int) -> UInt16 {
        UInt16(data[offset]) | (UInt16(data[offset + 1]) << 8)
    }

    private static func readUInt32(_ data: Data, at offset: Int) -> UInt32 {
        UInt32(data[offset])
            | (UInt32(data[offset + 1]) << 8)
            | (UInt32(data[offset + 2]) << 16)
            | (UInt32(data[offset + 3]) << 24)
    }
}
