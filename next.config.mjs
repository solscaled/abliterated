export default {
  serverExternalPackages: ['@nosana/kit', '@solana/web3.js', '@solana/spl-token', 'pg'],
  poweredByHeader: false,
  async headers() {
    return [{ source: '/:path*', headers: [
      { key: 'X-Frame-Options', value: 'DENY' }, { key: 'X-Content-Type-Options', value: 'nosniff' },
      { key: 'Referrer-Policy', value: 'no-referrer' },
      { key: 'Content-Security-Policy', value: "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'" + (process.env.NODE_ENV === 'development' ? " 'unsafe-eval'" : '') + "; connect-src 'self'" + (process.env.NODE_ENV === 'development' ? ' ws:' : '') + "; frame-ancestors 'none'; base-uri 'none'; form-action 'self'" },
    ] }];
  },
};
