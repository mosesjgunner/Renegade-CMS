import { withPayload } from '@payloadcms/next/withPayload'
import type { NextConfig } from 'next'

const nextConfig: NextConfig = {
  // Release verification may run beside a live standalone process. An explicit
  // alternate directory prevents a build from deleting files owned by that process.
  distDir: process.env.RENEGADE_NEXT_DIST_DIR || '.next',
  output: 'standalone',
  // Perf Pass 0, lane 08: dynamic filesystem reads rooted at the process
  // working directory (theme package discovery) make the standalone tracer
  // include the repository docs tree — 797 MB of the 1,209 MB artifact at
  // the Prompt 00 baseline. Docs are never read at runtime; exclude them
  // from tracing so the shipped artifact carries only runnable files.
  outputFileTracingExcludes: { '/*': ['./docs/**/*'] },
  env: { RENEGADE_ARTIFACT_SHA: process.env.RENEGADE_ARTIFACT_SHA ?? '' },
  generateBuildId: async () => process.env.RENEGADE_ARTIFACT_SHA || null,
  // Default Turbopack builds do not use the development-only Webpack watcher rules.
  turbopack: {},
  experimental: { webpackMemoryOptimizations: true },
  async headers() {
    const noindexHeader = [{ key: 'X-Robots-Tag', value: 'noindex, nofollow' }]
    // HARD-05 / F-4: conservative global security-header baseline.
    // Deliberately NOT a blanket CSP: no default-src/script-src is set
    // here, because the Payload admin and the Puck editor legitimately
    // load inline/dynamic resources a global policy would break, and
    // user-content responses already carry their own sandboxed CSP
    // per route (those response headers are unaffected — this baseline
    // only adds the three headers below). Frame protection uses CSP
    // frame-ancestors instead of X-Frame-Options so it composes with
    // the per-route CSP headers: same-origin framing (admin previews,
    // the editor) keeps working, cross-origin clickjacking framing is
    // refused. The one surface designed to be framed by third parties
    // — the podcast episode embed player — gets an explicit exception
    // rule after the global one; when two rules set the same header
    // key for a path, the later rule wins.
    const baselineHeaders = [
      { key: 'X-Content-Type-Options', value: 'nosniff' },
      { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
      { key: 'Content-Security-Policy', value: "frame-ancestors 'self'" },
    ]
    return [
      { source: '/:path*', headers: baselineHeaders },
      {
        source: '/podcasts/episodes/:slug/embed',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'Content-Security-Policy', value: 'frame-ancestors *' },
        ],
      },
      { source: '/login', headers: noindexHeader },
      { source: '/enroll', headers: noindexHeader },
      { source: '/setup', headers: noindexHeader },
      { source: '/guided-setup', headers: noindexHeader },
      { source: '/preview/:path*', headers: noindexHeader },
      { source: '/builder/:path*', headers: noindexHeader },
      { source: '/members/settings', headers: noindexHeader },
      { source: '/member-auth/:path*', headers: noindexHeader },
      { source: '/messages/:path*', headers: noindexHeader },
      { source: '/notifications/:path*', headers: noindexHeader },
      { source: '/preferences/:path*', headers: noindexHeader },
      { source: '/pos/:path*', headers: noindexHeader },
      { source: '/admin/:path*', headers: noindexHeader },
    ]
  },
  webpack: (config, { dev }) => {
    if (dev) {
      const ignored = config.watchOptions?.ignored
      config.watchOptions = {
        ...config.watchOptions,
        ignored:
          ignored instanceof RegExp
            ? new RegExp(
                [
                  ignored.source,
                  /[\\/](scratch|test-results|\.next[^\\/]*)[\\/]/.source,
                  /[\\/]docs[\\/]rc[\\/]evidence[\\/]/.source,
                ].join('|'),
              )
            : [
                ...(Array.isArray(ignored) ? ignored : ignored ? [ignored] : []),
                '**/scratch/**',
                '**/test-results/**',
                '**/.next*/**',
                '**/docs/rc/evidence/**',
              ],
      }
    }
    return config
  },
}

export default withPayload(nextConfig, { devBundleServerPackages: false })
