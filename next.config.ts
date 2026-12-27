import type { NextConfig } from 'next'

// Pages may only run their own code and talk to MOVA's Supabase project. Nobody may show them inside another site.
const supabase = process.env.SUPABASE_URL || 'https://*.supabase.co'
const evalInDev = process.env.NODE_ENV === 'development' ? " 'unsafe-eval'" : ''
const contentSecurityPolicy = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${evalInDev}`,
  "style-src 'self' 'unsafe-inline'",
  `connect-src 'self' ${supabase}`,
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ')

const config: NextConfig = {
  poweredByHeader: false,
  headers: async () => [
    {
      source: '/:path*',
      headers: [
        { key: 'Content-Security-Policy', value: contentSecurityPolicy },
        { key: 'X-Content-Type-Options', value: 'nosniff' },
        { key: 'X-Frame-Options', value: 'DENY' },
        { key: 'Referrer-Policy', value: 'no-referrer' },
      ],
    },
  ],
}

export default config
