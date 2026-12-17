---
name: "CocoCash Design System"
description: "Warm, high-legibility dark-mode financial system for small business owners 30+, pairing a deep forest-green canvas with vibrant lime accents and crisp humanist-geometric typography."
---

## Overview

CocoCash is a fast, approachable daily sales and *fiado* (tab) tracker built for independent merchants and small business owners aged 30 and older. The interface balances immediate clarity with modern craft: a calm, deep forest-green dark theme reduces eye strain during long workdays, while high-contrast lime-green actions make recording a sale effortless with one thumb.

The visual style is **Modern Tactile Utility**—clean tonal layering, generous touch targets (minimum 48px–56px for primary actions), readable typography with open counters, and zero visual clutter.

## Colors

The palette preserves CocoCash's signature deep forest-green background (`#12140C`) and energetic lime-green primary accent (`#9BC53D` / `#B6E256`), calibrated for WCAG AA contrast across all text and interactive controls.

- **Primary & Primary Container:** Vibrant lime-olive used for primary sales entry ("Digitar valor"), active navigation indicators, and key chart bars.
- **Secondary & Secondary Container:** Muted sage-olive for secondary actions like voice entry ("Falar valor") and active filter chips.
- **Surfaces:** Deep organic charcoal-greens that step outward cleanly (`surface` → `surface-container-low` → `surface-container` → `surface-container-high`) so cards and rows separate without harsh borders.
- **Semantic Status:** Warm coral-red for errors and overdue tabs; soft sage for completed sales.

```yaml
colors:
  light:
    primary: "#4B6700"
    on-primary: "#FFFFFF"
    primary-container: "#9BC53D"
    on-primary-container: "#394F00"
    secondary: "#546430"
    on-secondary: "#FFFFFF"
    secondary-container: "#D4E8A6"
    on-secondary-container: "#586934"
    tertiary: "#963793"
    on-tertiary: "#FFFFFF"
    tertiary-container: "#FC91F3"
    on-tertiary-container: "#7B1D7A"
    error: "#BA1A1A"
    on-error: "#FFFFFF"
    error-container: "#FFDAD6"
    on-error-container: "#93000A"
    background: "#F9FBEB"
    on-background: "#1A1D13"
    surface: "#F9FBEB"
    surface-dim: "#DADBCC"
    surface-bright: "#F9FBEB"
    surface-container-lowest: "#FFFFFF"
    surface-container-low: "#F3F5E5"
    surface-container: "#EEEFE0"
    surface-container-high: "#E8E9DA"
    surface-container-highest: "#E2E4D4"
    on-surface: "#1A1D13"
    surface-variant: "#E0E5CD"
    on-surface-variant: "#444937"
    outline: "#747966"
    outline-variant: "#C4C9B2"
    inverse-surface: "#2F3227"
    inverse-on-surface: "#F1F2E2"
    inverse-primary: "#AAD54B"
  dark:
    primary: "#B6E256"
    on-primary: "#253500"
    primary-container: "#9BC53D"
    on-primary-container: "#394F00"
    secondary: "#BBCE8E"
    on-secondary: "#273505"
    secondary-container: "#3C4C1A"
    on-secondary-container: "#A9BD7E"
    tertiary: "#FFBFF5"
    on-tertiary: "#5B005C"
    tertiary-container: "#FC91F3"
    on-tertiary-container: "#7B1D7A"
    error: "#FFB4AB"
    on-error: "#690005"
    error-container: "#93000A"
    on-error-container: "#FFDAD6"
    background: "#12140C"
    on-background: "#E2E4D4"
    surface: "#12140C"
    surface-dim: "#12140C"
    surface-bright: "#383A30"
    surface-container-lowest: "#0D0F07"
    surface-container-low: "#1A1D13"
    surface-container: "#1E2117"
    surface-container-high: "#282B21"
    surface-container-highest: "#33362B"
    on-surface: "#E2E4D4"
    surface-variant: "#444937"
    on-surface-variant: "#C4C9B2"
    outline: "#8E937E"
    outline-variant: "#444937"
    inverse-surface: "#E2E4D4"
    inverse-on-surface: "#2F3227"
    inverse-primary: "#4B6700"
```

## Typography

Replaced all-monospace UI copy with a warm, high-legibility sans-serif pairing tailored for 30+ readers on mobile screens. **Red Hat Display** anchors monetary totals and screen headings with confident geometric clarity, while **Instrument Sans** handles all labels, buttons, and sale descriptions with generous x-height and open counters. Currency amounts and timestamps always use `tabular-nums` so numbers align cleanly.

```yaml
typography:
  display-lg:
    fontFamily: "Red Hat Display"
    fontSize: 40px
    fontWeight: 700
    lineHeight: 48px
    letterSpacing: -0.5px
  display-lg-mobile:
    fontFamily: "Red Hat Display"
    fontSize: 32px
    fontWeight: 700
    lineHeight: 38px
    letterSpacing: -0.5px
  headline-lg:
    fontFamily: "Red Hat Display"
    fontSize: 34px
    fontWeight: 700
    lineHeight: 42px
    letterSpacing: -0.25px
  headline-lg-mobile:
    fontFamily: "Red Hat Display"
    fontSize: 24px
    fontWeight: 700
    lineHeight: 30px
    letterSpacing: -0.25px
  title-lg:
    fontFamily: "Red Hat Display"
    fontSize: 20px
    fontWeight: 700
    lineHeight: 26px
    letterSpacing: 0px
  title-md:
    fontFamily: "Instrument Sans"
    fontSize: 17px
    fontWeight: 600
    lineHeight: 24px
    letterSpacing: 0px
  body-lg:
    fontFamily: "Instrument Sans"
    fontSize: 16px
    fontWeight: 400
    lineHeight: 24px
    letterSpacing: 0px
  body-md:
    fontFamily: "Instrument Sans"
    fontSize: 15px
    fontWeight: 400
    lineHeight: 22px
    letterSpacing: 0px
  label-lg:
    fontFamily: "Instrument Sans"
    fontSize: 15px
    fontWeight: 600
    lineHeight: 20px
    letterSpacing: 0px
  label-md:
    fontFamily: "Instrument Sans"
    fontSize: 13px
    fontWeight: 500
    lineHeight: 18px
    letterSpacing: 0.1px
  label-sm:
    fontFamily: "Instrument Sans"
    fontSize: 12px
    fontWeight: 500
    lineHeight: 16px
    letterSpacing: 0.2px
```

## Layout & Spacing

Mobile-first single-column layout (`390px` base viewport) built on a strict `4px` / `8px` spacing scale. Page margins sit at `16px` (`page-margin`) with `16px` gaps between major sections and `12px` gaps inside card grids. Interactive controls maintain a minimum height of `48px` (`56px` for primary action buttons) so tapping is effortless on the go.

```yaml
spacing:
  gutter-xs: 4px
  gutter-sm: 8px
  gutter-md: 12px
  gutter-lg: 16px
  gutter-xl: 24px
  section: 28px
  page-margin: 16px
```

## Elevation & Depth

Hierarchy relies on **tonal surface stepping** paired with subtle `1px` `outline-variant` borders (`dark-outline-variant`) rather than heavy drop shadows. Primary surfaces (`dark-surface-container-low`) hold summary metrics, while interactive secondary cards and buttons step up to `dark-surface-container` or `dark-surface-container-high`.

## Shapes

Friendly, approachable geometry: `16px` (`lg`) for summary cards and primary action buttons, `12px` (`md`) for list items and secondary controls, and `9999px` (`full`) for badges and active navigation pills.

```yaml
rounded:
  sm: 6px
  DEFAULT: 10px
  md: 12px
  lg: 16px
  xl: 20px
  full: 9999px
```

## Motion & Micro-interaction

Interactions feel immediate and grounded. Button presses and tab switches respond in `120ms` using `ease-out`, while drawers and modals enter in `240ms` with a decelerating curve. Nothing loops or pulses unless actively recording voice input.

```yaml
motion:
  state-change:
    duration: 120ms
    delay: 0ms
    timingFunction: ease-out
  surface-enter:
    duration: 240ms
    delay: 0ms
    timingFunction: cubic-bezier(0.2, 0, 0, 1)
  surface-exit:
    duration: 160ms
    delay: 0ms
    timingFunction: cubic-bezier(0.3, 0, 1, 1)
```

## Voice & Content Strategy

- **Language & Tone:** Brazilian Portuguese (`pt-BR`), direct, encouraging, and jargon-free.
- **Capitalisation:** Sentence case for headings, buttons, and labels ("Digitar valor", "Falar valor", "Vendas de hoje", "Últimas vendas").
- **Numbers & Currency:** Brazilian Real formatted with space after symbol and comma decimal (`R$ 10,00`), 24h timestamps (`11:20`), always styled with `tabular-nums`.
- **Action Labels:** Clear verb + noun pairs ("Digitar valor", "Falar valor", "Ver histórico", "Editar").

## Components

Component implementations live as individual HTML sticker sheet files in
`components/`. Each file contains the canonical, styled HTML components with
`<!-- COMPONENT: name -->` comment markers. Read each file before use.

- **Badge** → `@components/badge.html` — `badge-numeric`, `badge-dot`
- **Button** → `@components/button.html` — `button-primary`, `button-icon`, `button-with-icon`
- **Card** → `@components/card.html` — `card-elevated`, `card-action`, `card-interactive`, `card-interactive-2`
- **List** → `@components/list.html` — `list-single`, `list-two-line`, `list-leading-icon`, `list-trailing-action`, `list-interactive`, `list-interactive-2`
- **Typography** → `@components/typography.html` — `typography-display`, `typography-body`, `typography-label`
