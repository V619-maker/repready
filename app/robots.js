export default function robots() {
  return {
    rules: {
      userAgent: '*',
      allow: '/',
      disallow: [
        '/api/',
        '/deck',
        '/coach',
        '/my-stats',
        '/dashboard',
        '/sign-in',
        '/simulate',
        '/demo',
        '/real-calls',
        '/pricing',   // redirect to /#pricing — no standalone content to index
      ],
    },
    sitemap: 'https://repready.site/sitemap.xml',
  }
}
