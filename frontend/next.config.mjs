/** The browser talks only to this origin; /api is forwarded to the NestJS backend. */
const backend = process.env.BACKEND_URL ?? 'http://localhost:3001';

export default {
  poweredByHeader: false,
  async rewrites() {
    return [{ source: '/api/:path*', destination: `${backend}/api/:path*` }];
  },
  // the UI sends one file per request, so this only needs to exceed the 50 MB file limit
  experimental: { proxyTimeout: 120_000, proxyClientMaxBodySize: '55mb' },
};
