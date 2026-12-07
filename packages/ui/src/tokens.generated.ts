// Generated from tokens/tokens.json by `pnpm --filter @nuoikenh/ui build:tokens`. Do not edit.

export const tokens = {
  "color": {
    "surface": {
      "base": "#eceeeb",
      "raised": "#f7f8f6",
      "sunken": "#dfe2de"
    },
    "ink": {
      "default": "#1b2230",
      "muted": "#4f5868",
      "inverse": "#f7f8f6"
    },
    "brand": {
      "default": "#1f4e8c",
      "strong": "#163a69",
      "subtle": "#d8e2f0"
    },
    "border": {
      "default": "#c5cac4"
    },
    "status": {
      "approve": "#2e7d5b",
      "reject": "#b3261e",
      "warn": "#b7791f",
      "info": "#1f4e8c"
    },
    "focus": "#1f4e8c"
  },
  "font": {
    "family": {
      "sans": [
        "Be Vietnam Pro",
        "system-ui",
        "sans-serif"
      ]
    },
    "weight": {
      "regular": 400,
      "medium": 500,
      "semibold": 600
    },
    "size": {
      "xs": "12px",
      "sm": "14px",
      "md": "16px",
      "lg": "18px",
      "xl": "21px",
      "2xl": "24px",
      "3xl": "36px",
      "4xl": "48px"
    },
    "line-height": {
      "tight": 1.2,
      "body": 1.5
    }
  },
  "space": {
    "1": "4px",
    "2": "8px",
    "3": "12px",
    "4": "16px",
    "5": "24px",
    "6": "32px",
    "7": "48px",
    "8": "64px"
  },
  "radius": {
    "control": "2px",
    "panel": "6px",
    "pill": "999px"
  },
  "motion": {
    "duration": {
      "quick": "120ms",
      "standard": "200ms",
      "deliberate": "320ms"
    },
    "easing": {
      "standard": [
        0.2,
        0,
        0,
        1
      ],
      "exit": [
        0.4,
        0,
        1,
        1
      ]
    }
  }
} as const;

export type Tokens = typeof tokens;
