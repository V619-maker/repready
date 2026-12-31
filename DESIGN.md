---
version: alpha
name: RepReady-Indigo
description: "A white-canvas B2B SaaS design system built around #ffffff backgrounds, near-black text (#0c0a09), and a signature purple-indigo accent (#5e6ad2) inspired by the Linear/Stripe/Notion convergence pattern. The system reads as confident, clean, and professional — a sales enablement platform that feels as polished as the enterprise tools it trains reps to sell against. Display type is Inter at 600–700 with measured negative tracking. Cards sit on warm neutral surfaces with subtle hairline borders. The indigo accent appears on the primary CTA, active states, focus rings, and progress indicators — never decoratively. Page rhythm leans on product screenshots and data visualizations framed in soft-shadowed cards."

colors:
  # Brand & Accent
  primary: "#5e6ad2"
  primary-hover: "#4f5bc3"
  primary-pressed: "#4650b4"
  primary-soft: "#818cf8"
  primary-bg: "rgba(94, 106, 210, 0.08)"
  primary-bg-hover: "rgba(94, 106, 210, 0.12)"
  on-primary: "#ffffff"

  # Surface
  canvas: "#ffffff"
  canvas-soft: "#f5f5f5"
  canvas-warm: "#fafaf9"
  surface-card: "#ffffff"
  surface-strong: "#f0efed"
  surface-dark: "#0c0a09"
  surface-dark-elevated: "#1c1917"

  # Text
  ink: "#0c0a09"
  ink-body: "#4e4e4e"
  ink-strong: "#292524"
  ink-muted: "#777169"
  ink-soft: "#a8a29e"
  on-dark: "#ffffff"
  on-dark-soft: "#a8a29e"

  # Hairlines & Borders
  hairline: "#e7e5e4"
  hairline-soft: "#f0efed"
  hairline-strong: "#d6d3d1"

  # Semantic
  success: "#16a34a"
  success-bg: "rgba(22, 163, 74, 0.08)"
  warning: "#eab308"
  warning-bg: "rgba(234, 179, 8, 0.08)"
  error: "#dc2626"
  error-bg: "rgba(220, 38, 38, 0.08)"

  # Overlay
  overlay: "rgba(12, 10, 9, 0.5)"
  backdrop: "rgba(12, 10, 9, 0.3)"

typography:
  display-xl:
    fontFamily: "'Inter', system-ui, -apple-system, sans-serif"
    fontSize: 56px
    fontWeight: 700
    lineHeight: 1.05
    letterSpacing: -1.4px
  display-lg:
    fontFamily: "'Inter', system-ui, -apple-system, sans-serif"
    fontSize: 40px
    fontWeight: 700
    lineHeight: 1.1
    letterSpacing: -0.8px
  display-md:
    fontFamily: "'Inter', system-ui, -apple-system, sans-serif"
    fontSize: 32px
    fontWeight: 600
    lineHeight: 1.15
    letterSpacing: -0.5px
  headline:
    fontFamily: "'Inter', system-ui, -apple-system, sans-serif"
    fontSize: 24px
    fontWeight: 600
    lineHeight: 1.25
    letterSpacing: -0.3px
  title:
    fontFamily: "'Inter', system-ui, -apple-system, sans-serif"
    fontSize: 20px
    fontWeight: 600
    lineHeight: 1.35
    letterSpacing: -0.1px
  subtitle:
    fontFamily: "'Inter', system-ui, -apple-system, sans-serif"
    fontSize: 18px
    fontWeight: 500
    lineHeight: 1.4
    letterSpacing: 0
  body-lg:
    fontFamily: "'Inter', system-ui, -apple-system, sans-serif"
    fontSize: 18px
    fontWeight: 400
    lineHeight: 1.6
    letterSpacing: 0
  body:
    fontFamily: "'Inter', system-ui, -apple-system, sans-serif"
    fontSize: 16px
    fontWeight: 400
    lineHeight: 1.5
    letterSpacing: 0
  body-strong:
    fontFamily: "'Inter', system-ui, -apple-system, sans-serif"
    fontSize: 16px
    fontWeight: 500
    lineHeight: 1.5
    letterSpacing: 0
  body-sm:
    fontFamily: "'Inter', system-ui, -apple-system, sans-serif"
    fontSize: 14px
    fontWeight: 400
    lineHeight: 1.5
    letterSpacing: 0
  caption:
    fontFamily: "'Inter', system-ui, -apple-system, sans-serif"
    fontSize: 13px
    fontWeight: 400
    lineHeight: 1.4
    letterSpacing: 0
  caption-uppercase:
    fontFamily: "'Inter', system-ui, -apple-system, sans-serif"
    fontSize: 12px
    fontWeight: 600
    lineHeight: 1.4
    letterSpacing: 0.8px
    textTransform: uppercase
  button:
    fontFamily: "'Inter', system-ui, -apple-system, sans-serif"
    fontSize: 15px
    fontWeight: 500
    lineHeight: 1.0
    letterSpacing: 0
  mono:
    fontFamily: "'Geist Mono', 'SF Mono', 'Fira Code', monospace"
    fontSize: 14px
    fontWeight: 400
    lineHeight: 1.5
    letterSpacing: 0

rounded:
  none: 0px
  xs: 4px
  sm: 6px
  md: 8px
  lg: 12px
  xl: 16px
  xxl: 24px
  pill: 9999px

spacing:
  xxs: 4px
  xs: 8px
  sm: 12px
  base: 16px
  md: 20px
  lg: 24px
  xl: 32px
  xxl: 48px
  section: 96px
  section-tablet: 64px
  section-mobile: 48px

elevation:
  ring: "rgba(0,0,0,0.06) 0px 0px 0px 1px, rgba(0,0,0,0.04) 0px 1px 2px, rgba(0,0,0,0.04) 0px 2px 4px"
  raised: "rgba(0,0,0,0.04) 0px 0px 1px, rgba(0,0,0,0.04) 0px 4px 4px"
  soft: "0 4px 16px rgba(0,0,0,0.04)"
  focus-ring: "0 0 0 3px rgba(94, 106, 210, 0.25)"

motion:
  fast: 150ms
  base: 200ms
  slow: 300ms
  ease: "cubic-bezier(0.2, 0, 0, 1)"
  spring: "cubic-bezier(0.34, 1.56, 0.64, 1)"

layout:
  container-max: 1200px
  gutter-desktop: 24px
  gutter-tablet: 16px
  gutter-mobile: 12px
  nav-height: 64px
  columns: 12

breakpoints:
  mobile: 640px
  tablet: 1024px
  desktop: 1280px

components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.on-primary}"
    typography: "{typography.button}"
    rounded: "{rounded.md}"
    padding: 10px 20px
    elevation: "none"
    transition: "background-color {motion.fast} {motion.ease}"
  button-primary-hover:
    backgroundColor: "{colors.primary-hover}"
    textColor: "{colors.on-primary}"
    typography: "{typography.button}"
    rounded: "{rounded.md}"
  button-primary-pressed:
    backgroundColor: "{colors.primary-pressed}"
    textColor: "{colors.on-primary}"
    typography: "{typography.button}"
    rounded: "{rounded.md}"
  button-secondary:
    backgroundColor: "{colors.canvas}"
    textColor: "{colors.ink}"
    typography: "{typography.button}"
    rounded: "{rounded.md}"
    padding: 10px 20px
    border: "1px solid {colors.hairline}"
  button-secondary-hover:
    backgroundColor: "{colors.canvas-soft}"
    textColor: "{colors.ink}"
    typography: "{typography.button}"
    rounded: "{rounded.md}"
    border: "1px solid {colors.hairline-strong}"
  button-ghost:
    backgroundColor: "transparent"
    textColor: "{colors.ink-body}"
    typography: "{typography.button}"
    rounded: "{rounded.md}"
    padding: 10px 20px
  button-ghost-hover:
    backgroundColor: "{colors.canvas-soft}"
    textColor: "{colors.ink}"
    typography: "{typography.button}"
    rounded: "{rounded.md}"
  button-on-dark:
    backgroundColor: "{colors.on-primary}"
    textColor: "{colors.ink}"
    typography: "{typography.button}"
    rounded: "{rounded.md}"
    padding: 10px 20px
  card-default:
    backgroundColor: "{colors.surface-card}"
    textColor: "{colors.ink}"
    typography: "{typography.body}"
    rounded: "{rounded.lg}"
    padding: 24px
    border: "1px solid {colors.hairline}"
  card-hover:
    backgroundColor: "{colors.surface-card}"
    textColor: "{colors.ink}"
    typography: "{typography.body}"
    rounded: "{rounded.lg}"
    padding: 24px
    border: "1px solid {colors.hairline-strong}"
    elevation: "{elevation.soft}"
  card-feature:
    backgroundColor: "{colors.canvas-soft}"
    textColor: "{colors.ink}"
    typography: "{typography.body}"
    rounded: "{rounded.lg}"
    padding: 32px
  card-pricing:
    backgroundColor: "{colors.surface-card}"
    textColor: "{colors.ink}"
    typography: "{typography.body}"
    rounded: "{rounded.xl}"
    padding: 32px
    border: "1px solid {colors.hairline}"
  card-pricing-featured:
    backgroundColor: "{colors.surface-dark}"
    textColor: "{colors.on-dark}"
    typography: "{typography.body}"
    rounded: "{rounded.xl}"
    padding: 32px
  card-stat:
    backgroundColor: "{colors.surface-card}"
    textColor: "{colors.ink}"
    typography: "{typography.body}"
    rounded: "{rounded.lg}"
    padding: 20px
    border: "1px solid {colors.hairline-soft}"
  badge-default:
    backgroundColor: "{colors.canvas-soft}"
    textColor: "{colors.ink-body}"
    typography: "{typography.caption}"
    rounded: "{rounded.pill}"
    padding: 4px 10px
  badge-primary:
    backgroundColor: "{colors.primary-bg}"
    textColor: "{colors.primary}"
    typography: "{typography.caption}"
    rounded: "{rounded.pill}"
    padding: 4px 10px
  badge-success:
    backgroundColor: "{colors.success-bg}"
    textColor: "{colors.success}"
    typography: "{typography.caption}"
    rounded: "{rounded.pill}"
    padding: 4px 10px
  badge-error:
    backgroundColor: "{colors.error-bg}"
    textColor: "{colors.error}"
    typography: "{typography.caption}"
    rounded: "{rounded.pill}"
    padding: 4px 10px
  text-input:
    backgroundColor: "{colors.canvas}"
    textColor: "{colors.ink}"
    typography: "{typography.body}"
    rounded: "{rounded.md}"
    padding: 10px 14px
    border: "1px solid {colors.hairline}"
  text-input-focused:
    backgroundColor: "{colors.canvas}"
    textColor: "{colors.ink}"
    typography: "{typography.body}"
    rounded: "{rounded.md}"
    padding: 10px 14px
    border: "1px solid {colors.primary}"
    elevation: "{elevation.focus-ring}"
  nav-bar:
    backgroundColor: "rgba(255, 255, 255, 0.85)"
    textColor: "{colors.ink}"
    typography: "{typography.body-sm}"
    rounded: "0"
    height: "{layout.nav-height}"
    backdropFilter: "blur(16px)"
    borderBottom: "1px solid {colors.hairline-soft}"
  footer:
    backgroundColor: "{colors.surface-dark}"
    textColor: "{colors.on-dark-soft}"
    typography: "{typography.body-sm}"
    rounded: "0"
    padding: 64px 24px
  progress-bar:
    backgroundColor: "{colors.hairline-soft}"
    fillColor: "{colors.primary}"
    rounded: "{rounded.pill}"
    height: 6px
  score-meter:
    backgroundColor: "{colors.hairline-soft}"
    fillColor: "{colors.primary}"
    rounded: "{rounded.pill}"
    height: 8px
  tooltip:
    backgroundColor: "{colors.surface-dark}"
    textColor: "{colors.on-dark}"
    typography: "{typography.caption}"
    rounded: "{rounded.sm}"
    padding: 6px 10px
  modal-overlay:
    backgroundColor: "{colors.overlay}"
  modal-content:
    backgroundColor: "{colors.surface-card}"
    textColor: "{colors.ink}"
    typography: "{typography.body}"
    rounded: "{rounded.xl}"
    padding: 24px
    elevation: "{elevation.raised}"
---

## Overview

RepReady's design system is built on the **RepReady Indigo** palette — a white-canvas, near-black text, single-accent system following the proven convergence pattern used by Linear (#5e6ad2), Stripe (#533afd), and Notion (#5645d4). The accent is **purple-indigo** `{colors.primary}` (#5e6ad2), used for the primary CTA, active states, focus rings, and scoring indicators — never decoratively.

The system prioritizes **clarity over cleverness**. As a B2B sales enablement platform, every surface serves one job: help the rep or manager understand their performance and take action. Cards are clean with warm hairline borders. Data is prominent. Typography is functional and confident.

Display type runs **Inter** at weight 600–700 with negative letter-spacing from -1.4px at 56px down to 0 at body. Inter is chosen for its legibility at all sizes, its tabular-figure support for score displays, and its availability across all systems.

The page rhythm alternates between **data-rich dashboard panels** (score cards, skill meters, session histories) and **clean white breathing space**. Product screenshots and simulation UI are framed in `{colors.canvas-soft}` panels with `{rounded.lg}` 12px corners.

**Key Characteristics:**
- **White-canvas system** — `{colors.canvas}` (#ffffff) is the default background, never cream or gray.
- **Purple-indigo brand accent** (`{colors.primary}` #5e6ad2) — used on primary CTAs, active nav, focus rings, progress fills, and score indicators.
- **Warm neutral surface palette** — canvas-soft (#f5f5f5), surface-strong (#f0efed), hairlines (#e7e5e4) — never cold blue-grays.
- Near-black body text (`{colors.ink}` #0c0a09) for maximum readability; secondary text in `{colors.ink-body}` (#4e4e4e).
- Cards use `{rounded.lg}` 12px corners with 1px hairline borders — never pill, rarely 16px.
- **Glass nav bar** with blur backdrop, pinned at the top.
- **Dark footer** (`{colors.surface-dark}` #0c0a09) for strong page anchoring.
- No second chromatic color. No atmospheric gradients. No decorative use of indigo.
- Semantic colors (success/warning/error) only in their functional roles.

## Colors

### Brand & Accent
- **Indigo** ({colors.primary}): The brand's signature accent — primary CTA, active navigation, focus rings, progress fills, skill scores.
- **Indigo Hover** ({colors.primary-hover}): Slightly darker (#4f5bc3) — hovered primary buttons.
- **Indigo Pressed** ({colors.primary-pressed}): Press-state (#4650b4) — active click state.
- **Indigo Soft** ({colors.primary-soft}): Lighter indigo (#818cf8) — chart accents, decorative highlights on dark backgrounds.
- **Indigo Background** ({colors.primary-bg}): 8% opacity indigo fill — badge backgrounds, hover states on indigo-tinted elements.

### Surface
- **Canvas** ({colors.canvas}): Default page background — pure white.
- **Canvas Soft** ({colors.canvas-soft}): One step down (#f5f5f5) — card interiors, section backgrounds, feature bands.
- **Canvas Warm** ({colors.canvas-warm}): Warmest background (#fafaf9) — alternating section bands.
- **Surface Card** ({colors.surface-card}): Card surface — white with hairline border.
- **Surface Strong** ({colors.surface-strong}): Strongest light surface (#f0efed) — active tab backgrounds, selected states.
- **Surface Dark** ({colors.surface-dark}): Near-black (#0c0a09) — footer, dark hero sections, featured pricing.
- **Surface Dark Elevated** ({colors.surface-dark-elevated}): One step above dark (#1c1917) — dark card surfaces.

### Text
- **Ink** ({colors.ink}): Primary text — near-black (#0c0a09) for headlines and labels.
- **Ink Body** ({colors.ink-body}): Body text (#4e4e4e) for paragraph content.
- **Ink Strong** ({colors.ink-strong}): Semi-bold text (#292524) for emphasized body.
- **Ink Muted** ({colors.ink-muted}): Helper text (#777169) for captions and secondary info.
- **Ink Soft** ({colors.ink-soft}): Tertiary text (#a8a29e) for placeholders and disabled.
- **On Dark** ({colors.on-dark}): White text on dark surfaces.
- **On Dark Soft** ({colors.on-dark-soft}): Muted text (#a8a29e) on dark surfaces.

### Hairlines
- **Hairline** ({colors.hairline}): Default 1px border (#e7e5e4) on cards, dividers, and inputs.
- **Hairline Soft** ({colors.hairline-soft}): Lighter border (#f0efed) for subtle separators.
- **Hairline Strong** ({colors.hairline-strong}): Stronger border (#d6d3d1) for hover states and emphasis.

### Semantic
- **Success** ({colors.success}): Green (#16a34a) for positive states, completed sessions, good scores.
- **Warning** ({colors.warning}): Yellow (#eab308) for attention states, mid-range scores.
- **Error** ({colors.error}): Red (#dc2626) for errors, low scores, destructive actions.

## Typography

### Font Family
The primary typeface is **Inter** (variable weight, free, open-source) loaded from Google Fonts or self-hosted. Inter is chosen for its exceptional legibility at small sizes, its comprehensive character set, and its tabular-figure support — critical for the score displays and stat cards that dominate RepReady's UI.

**Monospace** content (code snippets, API references) uses **Geist Mono** with SF Mono and Fira Code as fallbacks.

### Type Scale
The scale runs from 56px display-xl down to 12px caption-uppercase. Display sizes (32–56px) use negative letter-spacing (-0.5px to -1.4px) for the dense, editorial feel of top-tier SaaS marketing. Body sizes hold at 0 tracking for maximum readability in long-form content and dashboard labels.

**Hierarchy Rules:**
1. One `display-xl` per page — the hero headline only.
2. `display-lg` for section openers.
3. `headline` for card titles and feature headers.
4. `title` for stat labels and navigation.
5. `body` / `body-sm` for all running text.
6. `caption-uppercase` for eyebrow labels and category tags.

## Spacing & Layout

### Base Unit
The spacing system is built on a **4px base unit**. All spacing values are multiples of 4px.

### Section Rhythm
Sections are separated by `{spacing.section}` (96px on desktop, 64px on tablet, 48px on mobile). Within sections, card grids use `{spacing.lg}` (24px) gaps.

### Container
Content is constrained to `{layout.container-max}` (1200px) with responsive gutters (24px desktop, 16px tablet, 12px mobile). The nav is full-width with a blurred background.

### Grid
A 12-column grid underlies all layouts. Common configurations:
- **Hero:** full-width text center, or 7/5 split with text + visual
- **Features:** 3-column card grid (4-col each)
- **Dashboard:** sidebar (3-col) + main (9-col)
- **Pricing:** 3-column equal cards
- **Stats:** 4-column metric cards

## Components

### Buttons
Three tiers: **Primary** (indigo fill, white text), **Secondary** (white fill, hairline border, dark text), **Ghost** (transparent, no border). All use `{rounded.md}` (8px), never pill. The on-dark variant flips to white fill with dark text.

### Cards
Cards use `{rounded.lg}` (12px) with a 1px `{colors.hairline}` border. On hover, the border strengthens to `{colors.hairline-strong}` and a subtle `{elevation.soft}` shadow appears. Feature cards use `{colors.canvas-soft}` as background with no border. Stat cards use lighter `{colors.hairline-soft}` borders for a quieter feel.

### Badges
Small pills with `{rounded.pill}` and 4px 10px padding. Four variants: default (gray), primary (indigo-tinted), success (green-tinted), error (red-tinted). All use the semantic color at 8% opacity as background with the full semantic color as text.

### Score Indicators
The core RepReady UI element. Skill scores use `{colors.primary}` for the fill, `{colors.hairline-soft}` for the track. The score number is displayed in `{typography.display-md}` or `{typography.headline}` depending on context, colored with `{colors.primary}` for emphasis.

### Navigation
Glass nav bar: white at 85% opacity with 16px blur, pinned to top. Active nav links use `{colors.primary}` text color. The mobile nav collapses to a hamburger with a slide-out panel.

### Footer
Dark surface (`{colors.surface-dark}`) with muted text (`{colors.on-dark-soft}`). Logo in white. Links in `{colors.on-dark-soft}` with hover to `{colors.on-dark}`.

## Motion

### Principles
1. **Purposeful** — animation communicates state change, not decoration.
2. **Fast** — transitions use `{motion.fast}` (150ms) for button hovers and toggles.
3. **Smooth** — page transitions and card reveals use `{motion.base}` (200ms).
4. **Springy** — micro-interactions (score reveals, badge entries) use `{motion.spring}` easing.

### Common Patterns
- **Button hover:** background-color `{motion.fast}` `{motion.ease}`
- **Card hover:** border-color and box-shadow `{motion.base}` `{motion.ease}`
- **Page section entry:** opacity 0→1 + translateY 20px→0, `{motion.slow}` `{motion.ease}`, staggered by 50ms per child
- **Score meter fill:** width 0→final, `{motion.slow}` `{motion.spring}`, delayed 200ms after mount
- **Nav scroll:** background opacity transition `{motion.base}` `{motion.ease}`
- **Modal entry:** opacity + scale 0.95→1.0, `{motion.base}` `{motion.ease}`

## CSS Variable Mapping

The design tokens map to CSS custom properties consumed by Tailwind:

```css
:root {
  /* Core */
  --background: 0 0% 100%;           /* canvas */
  --foreground: 24 10% 4%;           /* ink #0c0a09 */

  /* Primary */
  --primary: 234 55% 59%;            /* indigo #5e6ad2 */
  --primary-foreground: 0 0% 100%;   /* on-primary */

  /* Secondary */
  --secondary: 24 6% 96%;            /* canvas-soft #f5f5f5 */
  --secondary-foreground: 24 10% 10%; /* ink-strong #292524 */

  /* Muted */
  --muted: 24 6% 96%;                /* canvas-soft */
  --muted-foreground: 33 5% 44%;     /* ink-muted #777169 */

  /* Accent */
  --accent: 234 55% 59%;             /* primary (indigo) */
  --accent-foreground: 0 0% 100%;    /* on-primary */

  /* Semantic */
  --destructive: 0 84% 60%;          /* error */
  --destructive-foreground: 0 0% 100%;

  /* Surfaces */
  --card: 0 0% 100%;                 /* surface-card */
  --card-foreground: 24 10% 4%;      /* ink */
  --popover: 0 0% 100%;
  --popover-foreground: 24 10% 4%;

  /* Borders */
  --border: 24 6% 90%;               /* hairline #e7e5e4 */
  --input: 24 6% 90%;                /* hairline */
  --ring: 234 55% 59%;               /* primary (focus rings) */

  --radius: 0.75rem;                 /* 12px = rounded.lg */
}
```

## Implementation Notes

### Tailwind Integration
RepReady uses Tailwind CSS with shadcn/ui components. All design tokens are exposed as CSS custom properties in `globals.css` and consumed via `hsl(var(--token))` in `tailwind.config.js`. This means changing the palette requires updating only the CSS variables — all components automatically pick up the new colors.

### Color Application Rules
1. **Never use raw hex values** in components — always reference tokens.
2. **One accent per surface** — indigo is the only chromatic color on any white surface.
3. **Semantic colors only for their intended role** — green for success, red for error, yellow for warning.
4. **Text hierarchy is mandatory** — headlines in `ink`, body in `ink-body`, helpers in `ink-muted`.
5. **Borders are warm** — always `hairline` family, never blue-gray or cold gray.

### Responsive Strategy
Mobile-first with these breakpoints:
- **< 640px:** single column, reduced section spacing, collapsed nav
- **640–1024px:** two-column grids, medium section spacing
- **1024–1280px:** full grid, full section spacing
- **> 1280px:** max-width container centered
