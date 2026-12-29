import { createHash } from 'node:crypto'
import sharp from 'sharp'
import { AppSpecSchema, canonicalAppJSON, type AppSpec } from './contracts'
import { deterministicSourceZip } from './app-source-kit'
import { domainProofHost } from './settings'
import { iosPublicAudioSwift } from './ios-public-audio-template'
import { iosAccountSwift } from './ios-account-template'
import { iosProtectedReaderSwift } from './ios-protected-reader-template'

const sha = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex')
const xml = (value: string) =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')
const plist = (body: string) =>
  '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict>' +
  body +
  '</dict></plist>\n'
const key = (name: string, value: string) =>
  '<key>' + xml(name) + '</key><string>' + xml(value) + '</string>'
const strings = (value: string) => JSON.stringify(value)
export const appleSourceToolchain = {
  template: 'apple-native-source-v1',
  deploymentTarget: '17.0',
  xcodeCandidate: '26.0',
  sdkCandidate: 'iOS 26.0',
  validated: false,
}
const swift =
  String.raw`import SwiftUI
import Foundation
import AVFoundation
import UniformTypeIdentifiers
import AuthenticationServices
import CryptoKit
import Security
import UIKit

struct FrozenSpec: Decodable, Sendable {
    let siteId: String; let appId: String; let origin: String; let audience: String
    let revision: Int; let name: String; let features: [String]; let iosId: String?
    static func load() -> FrozenSpec? {
        guard let url = Bundle.main.url(forResource: "renegade-spec", withExtension: "json"),
              let data = try? Data(contentsOf: url),
              let spec = try? JSONDecoder().decode(FrozenSpec.self, from: data),
              let host = URLComponents(string: spec.origin), host.scheme == "https",
              host.host != nil, host.user == nil, host.password == nil, host.port == nil,
              host.path.isEmpty, host.query == nil, host.fragment == nil else { return nil }
        return spec
    }
}
struct Article: Decodable, Identifiable {
    let siteId: String; let appId: String; let revision: Int; let resourceId: String
    let audience: String; let kind: String; let title: String; let summary: String
    var id: String { resourceId }
}
struct Feed: Decodable { let articles: [Article] }
struct SearchArticle: Decodable, Identifiable {
    let resourceId: String; let title: String; let summary: String
    var id: String { resourceId }
}
struct SearchFeed: Decodable { let items: [SearchArticle] }
struct Block: Decodable, Sendable { let text: String }
struct Detail: Decodable {
    let siteId: String; let appId: String; let origin: String; let revision: Int
    let kind: String; let visibility: String; let resourceId: String; let path: String
    let title: String; let blocks: [Block]
}
final class NoRedirect: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) { completionHandler(nil) }
}
struct PublicReader {
    let spec: FrozenSpec
    private func read(_ action: String, query: [URLQueryItem] = []) async throws -> Data {
        guard spec.audience == "reader",
              (action == "podcasts" ? spec.features.contains("podcasts") : spec.features.contains("articles")),
              ["articles", "article", "search", "podcasts"].contains(action),
              UUID(uuidString: spec.appId) != nil,
              var url = URLComponents(string: spec.origin + "/api/native/v1/reader/" + spec.appId + "/" + action)
        else { throw URLError(.badURL) }
        url.queryItems = query.isEmpty ? nil : query
        guard let address = url.url else { throw URLError(.badURL) }
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil; config.httpShouldSetCookies = false; config.urlCache = nil
        config.urlCredentialStorage = nil; config.requestCachePolicy = .reloadIgnoringLocalCacheData
        config.timeoutIntervalForRequest = 15
        let session = URLSession(configuration: config, delegate: NoRedirect(), delegateQueue: nil)
        defer { session.invalidateAndCancel() }
        var req = URLRequest(url: address); req.setValue("application/json", forHTTPHeaderField: "Accept")
        let (bytes, response) = try await session.bytes(for: req)
        guard let http = response as? HTTPURLResponse, http.statusCode == 200,
              http.url == address, http.mimeType == "application/json" else { throw URLError(.badServerResponse) }
        var data = Data()
        for try await byte in bytes {
            guard data.count < 262144 else { throw URLError(.dataLengthExceedsMaximum) }
            data.append(byte)
        }
        return data
    }
    func feed() async throws -> [Article] {
        let data = try await read("articles")
        return Array(try JSONDecoder().decode(Feed.self, from: data).articles.prefix(25)).filter {
            $0.siteId == spec.siteId && $0.appId == spec.appId && $0.revision == spec.revision &&
            $0.audience == "reader" && $0.kind == "article" && UUID(uuidString: $0.resourceId) != nil &&
            $0.title.utf16.count <= 200 && $0.summary.utf16.count <= 2000
        }
    }
    func search(_ query: String) async throws -> [SearchArticle] {
        let normalized = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !normalized.isEmpty, normalized.utf16.count <= 120 else { throw URLError(.badURL) }
        let data = try await read("search", query: [URLQueryItem(name:"q",value:normalized)])
        // Search is compact metadata only. Every result is resolved again
        // through the current same-site public article endpoint on selection.
        var seen = Set<String>()
        return Array(try JSONDecoder().decode(SearchFeed.self, from:data).items.prefix(10)).filter {
            UUID(uuidString:$0.resourceId) != nil && $0.title.count <= 200 &&
            $0.summary.count <= 2000 && seen.insert($0.resourceId.lowercased()).inserted
        }
    }
    func podcasts() async throws -> [PublicPodcast] {
        let data=try await read("podcasts")
        var seen=Set<String>()
        return Array(try JSONDecoder().decode([PublicPodcast].self,from:data).prefix(20)).filter {
            $0.valid(for:spec) && seen.insert($0.resourceId.lowercased()).inserted
        }
    }
    func article(_ id: String) async throws -> Detail {
        guard UUID(uuidString:id) != nil else {throw URLError(.badURL)}
        return try await articleLookup(URLQueryItem(name:"id",value:id))
    }
    func article(path:String) async throws -> Detail {
        guard safeNativeReaderPath(path,origin:spec.origin)==path else {throw URLError(.badURL)}
        return try await articleLookup(URLQueryItem(name:"path",value:path))
    }
    private func articleLookup(_ lookup:URLQueryItem) async throws -> Detail {
        let item=try JSONDecoder().decode(Detail.self,from:await read("article",query:[lookup]))
        guard item.siteId==spec.siteId,item.appId==spec.appId,item.origin==spec.origin,
              item.revision==spec.revision,item.visibility=="public",item.kind=="published-article",
              UUID(uuidString:item.resourceId) != nil,
              safeNativeReaderPath(item.path,origin:spec.origin)==item.path,
              (lookup.name=="id" ? item.resourceId==lookup.value : item.path==lookup.value),
              item.title.utf16.count<=200,item.blocks.count<=100,
              item.blocks.reduce(0, { $0 + $1.text.utf16.count }) <= 20000,
              item.blocks.allSatisfy({ $0.text.utf16.count <= 4000 }) else { throw URLError(.badServerResponse) }
        return item
    }
}
@main struct RenegadeNativeApp: App {
    var body: some Scene { WindowGroup { if let spec = FrozenSpec.load() { Home(spec:spec) } else { Text("App settings unavailable.") } } }
}
struct Home: View {
    let spec: FrozenSpec
    @StateObject private var account:NativeAccountController
    init(spec:FrozenSpec){self.spec=spec;_account=StateObject(wrappedValue:NativeAccountController(spec:spec))}
    @State private var articles: [Article] = []
    @State private var searchItems: [SearchArticle]? = nil
    @State private var query = ""
    @State private var generation = UUID()
    @State private var linkedArticle:NativeArticleRoute?
    @State private var status = "Loading published articles…"
    var body: some View {
        NavigationStack {
            List {
                if spec.audience == "reader" && spec.features.contains("articles") {
                    Text(status).accessibilityLabel(status)
                    TextField("Search published articles", text:$query)
                        .submitLabel(.search).onSubmit { Task { await search() } }
                    Button("Search") { Task { await search() } }
                        .disabled(query.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty)
                    Button("Refresh published articles") { Task { await load() } }
                    if let results = searchItems {
                        ForEach(results) { item in
                            NavigationLink(destination: ArticleView(spec:spec, id:item.id)) {
                                VStack(alignment:.leading) { Text(item.title).font(.headline); Text(item.summary).font(.subheadline) }
                            }
                        }
                    } else {
                        ForEach(articles) { item in
                            NavigationLink(destination: ArticleView(spec:spec, id:item.id)) { VStack(alignment:.leading) { Text(item.title).font(.headline); Text(item.summary).font(.subheadline) } }
                        }
                    }
                }
                if spec.audience == "reader" && spec.features.contains("podcasts") {
                    NavigationLink("Public podcasts",destination:PublicPodcastView(spec:spec))
                }
                if spec.audience=="staff" || spec.features.contains(where:{["community","membership","notifications","store"].contains($0)}) {
                    NavigationLink("Account",destination:NativeAccountView(account:account))
                }
                if spec.audience == "staff" {Text("Staff operations still require native source integration and device proof.")}
                Text("Source preview: installed device, member access, notifications and store submission are not yet verified.").font(.caption)
            }.navigationTitle(spec.name).task { await load() }
            .navigationDestination(item:$linkedArticle){route in LinkedNativeArticleView(account:account,path:route.path)}
        }.onOpenURL{url in
            if spec.audience=="reader",spec.features.contains("articles"),
               let path=safeNativeReaderPath(url.absoluteString,origin:spec.origin) {
                linkedArticle=NativeArticleRoute(path:path)
            }
        }
    }
    @MainActor private func load() async {
        guard spec.audience == "reader" && spec.features.contains("articles") else { return }
        let token = UUID(); generation = token
        query = ""; searchItems = nil; articles = []; status = "Loading published articles…"
        do {
            let result = try await PublicReader(spec:spec).feed()
            guard generation == token else { return }
            articles = result; status = articles.isEmpty ? "No public articles yet." : "Published articles"
        } catch {
            guard generation == token else { return }
            articles = []; status = "Connection unavailable. Try again."
        }
    }
    @MainActor private func search() async {
        let term = query.trimmingCharacters(in:.whitespacesAndNewlines)
        guard !term.isEmpty, term.utf16.count <= 120 else { status = "Enter up to 120 characters."; return }
        let token = UUID(); generation = token; searchItems = []; status = "Searching published articles…"
        do {
            let result = try await PublicReader(spec:spec).search(term)
            guard generation == token else { return }
            searchItems = result; status = result.isEmpty ? "No matching published articles." : "Search results"
        } catch {
            guard generation == token else { return }
            searchItems = []; status = "Search unavailable. Try again."
        }
    }
}
struct ArticleView: View {
    let spec: FrozenSpec; let id: String
    @State private var article: Detail?
    @State private var status = "Loading…"
    var body: some View {
        ScrollView { VStack(alignment:.leading,spacing:12) {
            if let item = article { Text(item.title).font(.title); ForEach(Array(item.blocks.enumerated()), id:\.offset) { entry in Text(entry.element.text) } }
            else { Text(status) }
        }.padding() }.task {
            do { article = try await PublicReader(spec:spec).article(id) }
            catch { status = "Article unavailable." }
        }
    }
}
` +
  iosPublicAudioSwift +
  iosAccountSwift +
  iosProtectedReaderSwift

function pbx(spec: AppSpec) {
  // Fixed identifiers belong to the generated project, not to tenant data.
  const bundle = spec.iosId!
  const localized = spec.locales.map((locale, index) => ({
    locale,
    id: 'BB' + (index + 1).toString(16).padStart(22, '0'),
  }))
  const localFiles = localized
    .map(
      ({ locale, id }) =>
        id +
        ' = {isa = PBXFileReference; lastKnownFileType = text.plist.strings; name = ' +
        strings(locale) +
        '; path = ' +
        strings(locale + '.lproj/InfoPlist.strings') +
        '; sourceTree = "<group>"; };',
    )
    .join('\n')
  const config = (id: string, kind: string, settings: string) =>
    id +
    ' = {isa = XCBuildConfiguration; buildSettings = {' +
    settings +
    '}; name = ' +
    kind +
    ';};'
  const target =
    'ASSETCATALOG_COMPILER_APPICON_NAME = AppIcon; GENERATE_INFOPLIST_FILE = NO; INFOPLIST_FILE = Renegade/Info.plist; CODE_SIGN_ENTITLEMENTS = Renegade/Renegade.entitlements; CODE_SIGNING_ALLOWED = NO; PRODUCT_NAME = Renegade; PRODUCT_BUNDLE_IDENTIFIER = ' +
    bundle +
    '; MARKETING_VERSION = ' +
    strings(spec.versionName) +
    '; CURRENT_PROJECT_VERSION = ' +
    spec.versionCode +
    '; SWIFT_VERSION = 5.0; TARGETED_DEVICE_FAMILY = "1,2"; IPHONEOS_DEPLOYMENT_TARGET = 17.0;'
  return `// !$*UTF8*$!
{ archiveVersion = 1; classes = {}; objectVersion = 56; objects = {
AA0000000000000000000001 = {isa = PBXProject; buildConfigurationList = AA0000000000000000000010; compatibilityVersion = "Xcode 14.0"; developmentRegion = ${strings(spec.locale)}; knownRegions = (${spec.locales.map(strings).join(', ')}, Base); mainGroup = AA0000000000000000000002; productRefGroup = AA0000000000000000000003; projectDirPath = ""; projectRoot = ""; targets = (AA0000000000000000000004); };
AA0000000000000000000002 = {isa = PBXGroup; children = (AA0000000000000000000005, AA0000000000000000000003); sourceTree = "<group>"; };
AA0000000000000000000003 = {isa = PBXGroup; children = (AA0000000000000000000006); name = Products; sourceTree = "<group>"; };
AA0000000000000000000004 = {isa = PBXNativeTarget; buildConfigurationList = AA0000000000000000000011; buildPhases = (AA0000000000000000000007, AA0000000000000000000008, AA0000000000000000000009); buildRules = (); dependencies = (); name = Renegade; productName = Renegade; productReference = AA0000000000000000000006; productType = "com.apple.product-type.application"; };
AA0000000000000000000005 = {isa = PBXGroup; children = (AA0000000000000000000020, AA0000000000000000000021, AA0000000000000000000022, AA0000000000000000000023, AA0000000000000000000024, AA0000000000000000000025); path = Renegade; sourceTree = "<group>"; };
AA0000000000000000000006 = {isa = PBXFileReference; explicitFileType = wrapper.application; path = Renegade.app; sourceTree = BUILT_PRODUCTS_DIR; };
AA0000000000000000000007 = {isa = PBXSourcesBuildPhase; buildActionMask = 2147483647; files = (AA0000000000000000000030); runOnlyForDeploymentPostprocessing = 0; };
AA0000000000000000000008 = {isa = PBXFrameworksBuildPhase; buildActionMask = 2147483647; files = (); runOnlyForDeploymentPostprocessing = 0; };
AA0000000000000000000009 = {isa = PBXResourcesBuildPhase; buildActionMask = 2147483647; files = (AA0000000000000000000031, AA0000000000000000000032, AA0000000000000000000033, AA0000000000000000000034); runOnlyForDeploymentPostprocessing = 0; };
AA0000000000000000000010 = {isa = XCConfigurationList; buildConfigurations = (AA0000000000000000000040, AA0000000000000000000041); defaultConfigurationIsVisible = 0; defaultConfigurationName = Release; };
AA0000000000000000000011 = {isa = XCConfigurationList; buildConfigurations = (AA0000000000000000000042, AA0000000000000000000043); defaultConfigurationIsVisible = 0; defaultConfigurationName = Release; };
AA0000000000000000000020 = {isa = PBXFileReference; lastKnownFileType = sourcecode.swift; path = NativeApp.swift; sourceTree = "<group>"; };
AA0000000000000000000021 = {isa = PBXFileReference; lastKnownFileType = folder.assetcatalog; path = Assets.xcassets; sourceTree = "<group>"; };
AA0000000000000000000022 = {isa = PBXFileReference; lastKnownFileType = text.plist.xml; path = PrivacyInfo.xcprivacy; sourceTree = "<group>"; };
AA0000000000000000000023 = {isa = PBXFileReference; lastKnownFileType = text.json; path = "renegade-spec.json"; sourceTree = "<group>"; };
AA0000000000000000000024 = {isa = PBXFileReference; lastKnownFileType = text.plist.xml; path = Info.plist; sourceTree = "<group>"; };
AA0000000000000000000025 = {isa = PBXVariantGroup; children = (${localized.map((x) => x.id).join(',')}); name = InfoPlist.strings; sourceTree = "<group>"; };
${localFiles}
AA0000000000000000000034 = {isa = PBXBuildFile; fileRef = AA0000000000000000000025; };
AA0000000000000000000030 = {isa = PBXBuildFile; fileRef = AA0000000000000000000020; };
AA0000000000000000000031 = {isa = PBXBuildFile; fileRef = AA0000000000000000000021; };
AA0000000000000000000032 = {isa = PBXBuildFile; fileRef = AA0000000000000000000022; };
AA0000000000000000000033 = {isa = PBXBuildFile; fileRef = AA0000000000000000000023; };
${config('AA0000000000000000000040', 'Debug', 'SDKROOT = iphoneos;')}
${config('AA0000000000000000000041', 'Release', 'SDKROOT = iphoneos;')}
${config('AA0000000000000000000042', 'Debug', target)}
${config('AA0000000000000000000043', 'Release', target)}
}; rootObject = AA0000000000000000000001; }
`
}
export async function renderAppleSourceKit(input: {
  spec: unknown
  specDigest: string
  icon: Buffer
  splash: Buffer
}) {
  const spec = AppSpecSchema.parse(input.spec)
  const host = domainProofHost(spec.origin)
  if (
    !host ||
    !spec.iosId ||
    sha(canonicalAppJSON(spec)) !== input.specDigest ||
    sha(input.icon) !== spec.icon.sha256 ||
    sha(input.splash) !== spec.splash.sha256
  )
    throw Error('Invalid Apple source inputs.')
  if (input.icon.length > 16 * 1024 * 1024 || input.splash.length > 16 * 1024 * 1024)
    throw Error('Brand image exceeds source limit.')
  const files: Record<string, Buffer> = {}
  const put = (path: string, value: string | Buffer) => {
    files[path] = Buffer.isBuffer(value) ? value : Buffer.from(value)
  }
  put('Renegade.xcodeproj/project.pbxproj', pbx(spec))
  const ref =
    '<BuildableReference BuildableIdentifier="primary" BlueprintIdentifier="AA0000000000000000000004" BuildableName="Renegade.app" BlueprintName="Renegade" ReferencedContainer="container:Renegade.xcodeproj"/>'
  put(
    'Renegade.xcodeproj/xcshareddata/xcschemes/Renegade.xcscheme',
    '<?xml version="1.0" encoding="UTF-8"?><Scheme version="1.7"><BuildAction parallelizeBuildables="YES" buildImplicitDependencies="YES"><BuildActionEntries><BuildActionEntry buildForTesting="YES" buildForRunning="YES" buildForProfiling="YES" buildForArchiving="YES" buildForAnalyzing="YES">' +
      ref +
      '</BuildActionEntry></BuildActionEntries></BuildAction><LaunchAction buildConfiguration="Debug"><BuildableProductRunnable runnableDebuggingMode="0">' +
      ref +
      '</BuildableProductRunnable></LaunchAction><ArchiveAction buildConfiguration="Release" revealArchiveInOrganizer="YES"/></Scheme>',
  )
  const usageKeys = {
    camera: 'NSCameraUsageDescription',
    microphone: 'NSMicrophoneUsageDescription',
    'photo-library': 'NSPhotoLibraryUsageDescription',
    notifications: null,
  } as const
  const defaultDescriptions =
    spec.usageDescriptions.find((entry) => entry.locale === spec.locale)?.permissions ?? []
  const defaultUsage = defaultDescriptions
    .flatMap((entry) =>
      usageKeys[entry.permission] ? [key(usageKeys[entry.permission]!, entry.description)] : [],
    )
    .join('')
  put(
    'Renegade/Info.plist',
    plist(
      key('CFBundleDisplayName', spec.name) +
        key('CFBundleIdentifier', '$(PRODUCT_BUNDLE_IDENTIFIER)') +
        key('CFBundleExecutable', '$(EXECUTABLE_NAME)') +
        key('CFBundlePackageType', 'APPL') +
        key('CFBundleShortVersionString', '$(MARKETING_VERSION)') +
        key('CFBundleVersion', '$(CURRENT_PROJECT_VERSION)') +
        key('CFBundleDevelopmentRegion', spec.locale) +
        key('CFBundleName', '$(PRODUCT_NAME)') +
        '<key>CFBundleURLTypes</key><array><dict><key>CFBundleURLName</key><string>Renegade native sign-in</string><key>CFBundleURLSchemes</key><array><string>' +
        xml(spec.iosId) +
        '</string></array></dict></array>' +
        defaultUsage +
        (spec.audience === 'reader' && spec.features.includes('podcasts')
          ? '<key>UIBackgroundModes</key><array><string>audio</string></array>'
          : '') +
        '<key>UILaunchScreen</key><dict><key>UIImageName</key><string>Splash</string></dict>',
    ),
  )
  put(
    'Renegade/Renegade.entitlements',
    plist(
      '<key>com.apple.developer.associated-domains</key><array><string>applinks:' +
        xml(host) +
        '</string></array>',
    ),
  )
  put(
    'Renegade/PrivacyInfo.xcprivacy',
    plist(
      '<key>NSPrivacyTracking</key><false/><key>NSPrivacyTrackingDomains</key><array/><key>NSPrivacyCollectedDataTypes</key><array/><key>NSPrivacyAccessedAPITypes</key><array/>',
    ),
  )
  for (const locale of spec.locales) {
    const descriptions =
      spec.usageDescriptions.find((entry) => entry.locale === locale)?.permissions ?? []
    const entries = [
      ['CFBundleDisplayName', spec.name],
      ...descriptions.flatMap((entry) =>
        usageKeys[entry.permission] ? [[usageKeys[entry.permission]!, entry.description]] : [],
      ),
    ]
    put(
      'Renegade/' + locale + '.lproj/InfoPlist.strings',
      entries.map(([k, v]) => strings(k) + ' = ' + strings(v) + ';').join('\n') + '\n',
    )
  }
  put('Renegade/NativeApp.swift', swift)
  put('Renegade/renegade-spec.json', canonicalAppJSON(spec) + '\n')
  put(
    'Renegade/Assets.xcassets/Contents.json',
    JSON.stringify({ info: { author: 'xcode', version: 1 } }),
  )
  put(
    'Renegade/Assets.xcassets/AppIcon.appiconset/Contents.json',
    JSON.stringify({
      images: [{ filename: 'Icon.png', idiom: 'universal', platform: 'ios', size: '1024x1024' }],
      info: { author: 'xcode', version: 1 },
    }),
  )
  put(
    'Renegade/Assets.xcassets/AppIcon.appiconset/Icon.png',
    await sharp(input.icon, { limitInputPixels: 25_000_000, failOn: 'error' })
      .resize(1024, 1024, { fit: 'contain', background: spec.colors.background })
      .flatten({ background: spec.colors.background })
      .removeAlpha()
      .png()
      .toBuffer(),
  )
  put(
    'Renegade/Assets.xcassets/Splash.imageset/Contents.json',
    JSON.stringify({
      images: [{ filename: 'Splash.png', idiom: 'universal' }],
      info: { author: 'xcode', version: 1 },
    }),
  )
  put(
    'Renegade/Assets.xcassets/Splash.imageset/Splash.png',
    await sharp(input.splash, { limitInputPixels: 25_000_000, failOn: 'error' })
      .resize(512, 512, { fit: 'contain', background: spec.colors.background })
      .png()
      .toBuffer(),
  )
  put(
    'README-source-kit.txt',
    'Renegade Apple source kit — NOT an IPA.\nNo Apple signing profile, keys, Xcode or installed-device proof. Candidate Xcode 26.0 / iOS 26.0 is UNVERIFIED; use an owner-approved Mac and verify the exact toolchain and current store rules.\nSource includes bounded public articles, search, a native public podcast range player, and system-browser process-memory account sign-in scaffolding; Swift compilation and all installed-device behavior are unverified. Protected article and foreground member podcast source uses existing entitlement endpoints; installed-device access/revocation, staff operations, commerce, notifications and universal link proof remain incomplete. Privacy manifest is source-draft evidence, not a verified final disclosure. Signing disabled by default.\n',
  )
  put('renegade-toolchain.json', canonicalAppJSON(appleSourceToolchain) + '\n')
  const entries = Object.entries(files)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([path, bytes]) => ({ path, sha256: sha(bytes), bytes: bytes.length }))
  const projectDigest = sha(canonicalAppJSON(entries))
  put(
    'renegade-inputs.json',
    canonicalAppJSON({
      template: appleSourceToolchain.template,
      specDigest: input.specDigest,
      digest: projectDigest,
      files: entries,
    }) + '\n',
  )
  const bytes = deterministicSourceZip(files)
  return { files, bytes, digest: sha(bytes), projectDigest, specDigest: input.specDigest }
}
