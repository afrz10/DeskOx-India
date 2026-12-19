---
name: "DESK OX Design System"
description: "Minimalist, iOS-inspired Windows 11 desktop utility design system with restrained glassmorphism, crisp Apple-like blue accents, and light/dark theme parity."
---

## Overview

DESK OX is a calm, precision-engineered Windows 11 desktop utility that turns an Android smartphone into a wired or wireless external monitor. The interface blends the tactile clarity of macOS and modern iOS with native Windows 11 desktop ergonomics.

- **Brand Personality:** Calm, trustworthy, technical without clutter. Every surface has a clear functional job.
- **Target Audience:** Laptop users, developers, designers, and remote workers who need a reliable second screen on the go.
- **Design Style:** Minimalist desktop utility with restrained glassmorphism—translucent surfaces, subtle backdrop blur, hairline low-opacity borders, and soft, realistic depth. No neon accents, no decorative gradients, and no oversized illustrations.

## Colors

The palette anchors on warm off-white (`#F5F5F7`) in light mode and deep graphite (`#17181C`) in dark mode, paired with a restrained Apple-like blue (`#0066CC` in light mode, `#69A9FF` in dark mode) reserved for primary actions, active navigation states, and active connection indicators.

- **Primary:** Restrained Apple-like blue for primary actions, active states, and focus rings.
- **Surfaces:** Warm off-white (`#F5F5F7`) canvas with crisp white (`#FFFFFF`) elevated cards in light mode; deep graphite (`#17181C`) canvas with layered graphite surfaces (`#1E2026`, `#262830`) in dark mode.
- **Semantic Status:** Green (`success`) for active USB/Wi-Fi display links, amber (`warning`) for degraded signal or pairing prompts, and red (`error`) for disconnected or failed states.

```yaml
colors:
  light:
    primary: "#0066CC"
    on-primary: "#FFFFFF"
    primary-container: "#E5F0FF"
    on-primary-container: "#003366"
    secondary: "#565F72"
    on-secondary: "#FFFFFF"
    secondary-container: "#E8ECF4"
    on-secondary-container: "#283141"
    background: "#F5F5F7"
    on-background: "#1D1D1F"
    surface: "#F5F5F7"
    surface-dim: "#E5E5EA"
    surface-bright: "#FFFFFF"
    surface-container-lowest: "#FFFFFF"
    surface-container-low: "#F9F9FB"
    surface-container: "#F0F0F4"
    surface-container-high: "#E8E8EE"
    surface-container-highest: "#DFDFE6"
    on-surface: "#1D1D1F"
    on-surface-variant: "#6E6E73"
    outline: "#86868B"
    outline-variant: "#D2D2D7"
    success: "#1B7A43"
    on-success: "#FFFFFF"
    success-container: "#E3F6EB"
    on-success-container: "#0D4424"
    warning: "#9B4500"
    on-warning: "#FFFFFF"
    warning-container: "#FFF0E5"
    on-warning-container: "#532200"
    error: "#C42B1C"
    on-error: "#FFFFFF"
    error-container: "#FDECEC"
    on-error-container: "#6E0A12"
  dark:
    primary: "#69A9FF"
    on-primary: "#001B3E"
    primary-container: "#153666"
    on-primary-container: "#D7E3FF"
    secondary: "#BEC6DC"
    on-secondary: "#283141"
    secondary-container: "#2A2D36"
    on-secondary-container: "#DAE2F9"
    background: "#17181C"
    on-background: "#F5F5F7"
    surface: "#17181C"
    surface-dim: "#121316"
    surface-bright: "#262830"
    surface-container-lowest: "#121316"
    surface-container-low: "#1C1D22"
    surface-container: "#22242B"
    surface-container-high: "#2A2C35"
    surface-container-highest: "#323540"
    on-surface: "#F5F5F7"
    on-surface-variant: "#98989F"
    outline: "#6E6E75"
    outline-variant: "#32343D"
    success: "#6CE09A"
    on-success: "#00391A"
    success-container: "#134929"
    on-success-container: "#C3FFCE"
    warning: "#FFB68E"
    on-warning: "#532200"
    warning-container: "#542607"
    on-warning-container: "#FFDBCA"
    error: "#FF8983"
    on-error: "#490006"
    error-container: "#671214"
    on-error-container: "#FFDAD7"
```

## Typography

SF Pro-inspired hierarchy using **Mulish** for medium-weight display and section headings, **Instrument Sans** for crisp UI copy and controls, and **Source Code Pro** for IP addresses, latency metrics, resolutions, and USB/ADB diagnostics. All numeric metrics and timestamps use `tabular-nums`.

```yaml
typography:
  display-lg:
    fontFamily: "Mulish"
    fontSize: 34px
    fontWeight: 600
    lineHeight: 40px
    letterSpacing: -0.5px
  display-lg-mobile:
    fontFamily: "Mulish"
    fontSize: 28px
    fontWeight: 600
    lineHeight: 34px
    letterSpacing: -0.25px
  headline-lg:
    fontFamily: "Mulish"
    fontSize: 24px
    fontWeight: 600
    lineHeight: 30px
    letterSpacing: -0.3px
  headline-md:
    fontFamily: "Mulish"
    fontSize: 18px
    fontWeight: 600
    lineHeight: 24px
    letterSpacing: -0.2px
  title-md:
    fontFamily: "Instrument Sans"
    fontSize: 15px
    fontWeight: 600
    lineHeight: 20px
    letterSpacing: -0.1px
  body-md:
    fontFamily: "Instrument Sans"
    fontSize: 14px
    fontWeight: 400
    lineHeight: 20px
    letterSpacing: 0px
  body-sm:
    fontFamily: "Instrument Sans"
    fontSize: 13px
    fontWeight: 400
    lineHeight: 18px
    letterSpacing: 0px
  label-lg:
    fontFamily: "Instrument Sans"
    fontSize: 13px
    fontWeight: 500
    lineHeight: 18px
    letterSpacing: 0px
  label-sm:
    fontFamily: "Instrument Sans"
    fontSize: 12px
    fontWeight: 500
    lineHeight: 16px
    letterSpacing: 0.2px
  mono-sm:
    fontFamily: "Source Code Pro"
    fontSize: 12px
    fontWeight: 500
    lineHeight: 16px
    letterSpacing: 0px
```

## Layout & Spacing

DESK OX uses a Windows 11 desktop application shell (`1280px` landscape viewport) with a compact `220px` left sidebar and a spacious, scrollable main content canvas (`max-w-[1040px]`). A strict 4px/8px spacing scale keeps card padding (`20px`–`24px`), grid gutters (`16px`–`20px`), and section spacing (`24px`) consistent across all five screens.

```yaml
spacing:
  gutter-xs: 4px
  gutter-sm: 8px
  gutter-md: 16px
  gutter-lg: 20px
  gutter-xl: 24px
  section: 32px
  page-margin: 28px
```

## Elevation & Depth

Depth is achieved through subtle tonal layering and restrained glassmorphism:
- **Sidebar & Title Bar:** Translucent surface (`bg-light-surface-container-low/80 dark:bg-dark-surface-container-low/80`) with `backdrop-blur-md` and a 1px hairline border (`border-light-outline-variant/60 dark:border-dark-outline-variant/60`).
- **Cards & Control Panels:** Crisp elevated containers (`bg-light-surface-container-lowest/90 dark:bg-dark-surface-container/85`) with `backdrop-blur-sm`, 1px low-opacity border, and soft ambient shadow (`shadow-[0_2px_12px_rgba(0,0,0,0.04)]`).
- **Modals & Confirmation Dialogs:** Frosted overlay (`backdrop-blur-md`) with `shadow-[0_16px_40px_rgba(0,0,0,0.12)]` so destructive actions feel deliberate and grounded.

## Shapes

Controlled, modern iOS/Windows 11 corner radii—never overly rounded cartoon cards:
- `sm` (`6px`): Badges, keyboard shortcuts, inline status pills.
- `DEFAULT` (`8px`): Buttons, inputs, sidebar navigation items, segmented controls.
- `md` (`12px`): Inner sub-cards, device list rows, diagnostic blocks.
- `lg` (`16px`): Primary dashboard cards, modal dialogs, display preview frames.

```yaml
rounded:
  sm: 6px
  DEFAULT: 8px
  md: 12px
  lg: 16px
  full: 9999px
```

## Motion & Micro-interaction

Transitions are crisp, quiet, and functional:
- Hover and selection states respond in `120ms` (`ease-out`).
- Panel reveals, toggles, and modal dialogs animate in `200ms` (`cubic-bezier(0.2, 0, 0, 1)`), animating only `opacity`, `transform`, and color properties.
- No decorative looping animations; status indicators use subtle static dots or clean progress bars when actively connecting.

```yaml
motion:
  state-change:
    duration: 120ms
    delay: 0ms
    timingFunction: ease-out
  surface-enter:
    duration: 200ms
    delay: 0ms
    timingFunction: cubic-bezier(0.2, 0, 0, 1)
  surface-exit:
    duration: 150ms
    delay: 0ms
    timingFunction: cubic-bezier(0.3, 0, 1, 1)
```

## Voice & Content Strategy

- **Tone:** Direct, calm, technical-yet-approachable. Avoid marketing fluff ("Seamlessly", "Reimagine", "Supercharge").
- **Capitalisation:** Sentence case for headings, descriptions, and settings labels; Title Case only for proper nouns (`DESK OX`, `Windows 11`, `Android`, `USB-C`, `Wi-Fi 6`).
- **Action Labels:** Specific verb + noun phrases (`Connect Display`, `Disconnect Device`, `Start Extended Display`, `Run Diagnostics`).
- **States & Metrics:** Always pair status colors with clear text labels (`Connected via USB`, `Ready to Pair`, `Disconnected`) and use `tabular-nums` for latency (`4 ms`), refresh rate (`120 Hz`), resolution (`2400 × 1080`), and battery (`84%`).

## Components

Component implementations live as individual HTML sticker sheet files in
`components/`. Each file contains the canonical, styled HTML components with
`<!-- COMPONENT: name -->` comment markers. Read each file before use.

- **Badge** → `@components/badge.html` — `badge-numeric`, `badge-dot`
- **Button** → `@components/button.html` — `button-primary`, `button-icon`, `button-with-icon`
- **Card** → `@components/card.html` — `card-elevated`, `card-action`, `card-interactive`, `card-interactive-2`
- **Modal** → `@components/modal.html` — `modal-standard`, `modal-alert`, `modal-drawer`
- **Toggle** → `@components/toggle.html` — `toggle-standard`, `toggle-label`, `toggle-description`
- **Typography** → `@components/typography.html` — `typography-display`, `typography-body`, `typography-label`
