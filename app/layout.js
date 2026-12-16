import { ClerkProvider } from '@clerk/nextjs';
import './globals.css';
import Link from 'next/link';

// Next.js 15: ClerkProvider requires NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY at
// render time, which isn't available during static build.  Force every page
// under this layout to render dynamically (matches RepReady's reality —
// every page either needs auth or sits inside ClerkProvider).
export const dynamic = 'force-dynamic'

export const metadata = {
  metadataBase: new URL('https://repready.site'),
  title: 'RepReady — AI Sales Negotiation Simulator for Teams',
  description: 'RepReady gives B2B sales reps live, voice-to-voice negotiation practice against hostile AI buyers, with real-time coaching and deal health scoring per rep.',
  keywords: 'AI sales training, B2B sales negotiation simulator, sales roleplay AI, sales coaching software, sales rep practice tool',
  robots: 'index, follow',
  authors: [{ name: 'RepReady' }],
  alternates: { canonical: 'https://repready.site/' },
  openGraph: {
    type: 'website',
    url: 'https://repready.site/',
    title: 'RepReady — AI B2B Sales Negotiation Simulator',
    description: 'Train your sales reps on hostile AI buyers before they face real prospects. Voice-to-voice negotiations, real-time coaching, deal health scoring.',
    images: [{ url: 'https://repready.site/og-image.png' }],
    siteName: 'RepReady',
  },
  twitter: {
    card: 'summary_large_image',
    title: 'RepReady — AI B2B Sales Negotiation Simulator',
    description: 'Train your sales reps on hostile AI buyers before they face real prospects.',
    images: ['https://repready.site/og-image.png'],
  },
};

export default function RootLayout({ children }) {
  return (
   <ClerkProvider forceRedirectUrl="/deck">
      <html lang="en">
        <head>
          <link rel="preconnect" href="https://fonts.googleapis.com" />
          <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
          <link
            href="https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@400;700&family=JetBrains+Mono:wght@400&family=Sora:wght@400;600;700;800&family=DM+Sans:wght@300;400;500&family=DM+Mono:wght@400;500&display=swap"
            rel="stylesheet"
          />
          <script
            type="application/ld+json"
            dangerouslySetInnerHTML={{
              __html: JSON.stringify({
                "@context": "https://schema.org",
                "@type": "FAQPage",
                "mainEntity": [
                  { "@type": "Question", "name": "Who is RepReady built for?", "acceptedAnswer": { "@type": "Answer", "text": "RepReady is built for B2B sales teams of 5 or more — SDRs, AEs, and the managers who run them. If your team loses deals on objections, pricing pressure, or procurement pushback, RepReady is built for you." } },
                  { "@type": "Question", "name": "How is this different from traditional sales training or roleplay?", "acceptedAnswer": { "@type": "Answer", "text": "Traditional training is episodic. RepReady is always-on. Your reps get hostile AI buyers available 24/7, scored sessions, and a coaching debrief after every call. No scheduling, no bias, no holding back." } },
                  { "@type": "Question", "name": "How quickly can my team get started?", "acceptedAnswer": { "@type": "Answer", "text": "Your team can run their first simulation in under 10 minutes. No integration required, no IT dependency. Sign up, pick a scenario, and go." } },
                  { "@type": "Question", "name": "How does RepReady pricing work?", "acceptedAnswer": { "@type": "Answer", "text": "RepReady starts at $49/seat/month with a 5-seat minimum. Volume discounts apply at 15+ seats." } },
                  { "@type": "Question", "name": "What sales scenarios are available right now?", "acceptedAnswer": { "@type": "Answer", "text": "RepReady ships with four AI buyer personas — Richard (VP Procurement, logistics), Sandra (IT Director, financial services), Priya Malhotra (VP Procurement, Indian NBFC), and Rakesh Iyer (AVP Digital Transformation, Indian insurer). You can also build custom buyer scenarios for your market, or import a real call recording so the AI replays that buyer's style. The buyer gets harder as your scores improve." } },
                  { "@type": "Question", "name": "Is our data private and secure?", "acceptedAnswer": { "@type": "Answer", "text": "Yes. All session data is encrypted in transit and at rest. Your team's recordings and coaching data are never used to train AI models without your explicit written consent." } }
                ]
              })
            }}
          />
          <script
            type="application/ld+json"
            dangerouslySetInnerHTML={{
              __html: JSON.stringify({
                "@context": "https://schema.org",
                "@type": "SoftwareApplication",
                "name": "RepReady",
                "applicationCategory": "BusinessApplication",
                "description": "AI-powered B2B sales negotiation simulator with voice personas, real-time coaching, and deal health scoring.",
                "url": "https://repready.site",
                "offers": {
                  "@type": "AggregateOffer",
                  "lowPrice": "49",
                  "priceCurrency": "USD",
                  "offers": [
                    {
                      "@type": "Offer",
                      "name": "Team",
                      "price": "49",
                      "priceCurrency": "USD",
                      "unitText": "per seat per month",
                      "description": "5-seat minimum. Volume discounts at 15+ seats."
                    },
                    {
                      "@type": "Offer",
                      "name": "Enterprise",
                      "description": "Custom pricing for 100+ reps or regulated industries."
                    }
                  ]
                }
              })
            }}
          />
        </head>

        <body className="antialiased">

          <main className="relative flex-grow z-10">
            {children}
          </main>

          <div
            className="fixed inset-0 opacity-[0.03] pointer-events-none z-0"
            style={{ backgroundImage: 'linear-gradient(#000 1px, transparent 1px), linear-gradient(90deg, #000 1px, transparent 1px)', backgroundSize: '60px 60px' }}
          />

        </body>
      </html>
    </ClerkProvider>
  );
}
