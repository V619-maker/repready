export default function sitemap() {
  const baseUrl = 'https://repready.site'
  const now = new Date()

  // Only include pages that render real content — not redirects (/pricing → /#pricing,
  // /demo → /deck) or auth-walled app routes (/deck, /coach, /simulate, etc.).
  return [
    { url: `${baseUrl}/`, lastModified: now, changeFrequency: 'weekly', priority: 1 },
    { url: `${baseUrl}/trust`, lastModified: now, changeFrequency: 'monthly', priority: 0.5 },
    { url: `${baseUrl}/trust/brief`, lastModified: now, changeFrequency: 'monthly', priority: 0.4 },
    { url: `${baseUrl}/privacy`, lastModified: now, changeFrequency: 'yearly', priority: 0.3 },
    { url: `${baseUrl}/terms`, lastModified: now, changeFrequency: 'yearly', priority: 0.3 },
  ]
}
