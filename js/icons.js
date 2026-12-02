/** Araç çubuğu simgeleri (satır içi SVG, currentColor). */

const attrs =
  'viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"';

export const ICONS = {
  pen: `<svg ${attrs}><path d="M16.6 3.4l4 4L7.1 20.9H3.1v-4L16.6 3.4z"/><path d="M14.1 5.9l4 4"/></svg>`,
  fountain: `<svg ${attrs}><path d="M12 2.6l5.4 6.6L12 21.4 6.6 9.2 12 2.6z"/><path d="M12 9v6.5"/><circle cx="12" cy="12.6" r="1.15" fill="currentColor" stroke="none"/></svg>`,
  dotted: `<svg ${attrs}><circle cx="4.2" cy="12" r="1.35" fill="currentColor" stroke="none"/><circle cx="8.1" cy="12" r="1.35" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.35" fill="currentColor" stroke="none"/><circle cx="15.9" cy="12" r="1.35" fill="currentColor" stroke="none"/><circle cx="19.8" cy="12" r="1.35" fill="currentColor" stroke="none"/></svg>`,
  highlighter: `<svg ${attrs}><path d="M9.2 3.4l6.4 6.4-6.8 6.8H4.6v-4.2L9.2 3.4z"/><path d="M7.1 12.9l4.2 4.2"/><path d="M12.7 18h8"/></svg>`,
  laser: `<svg ${attrs}><path d="M4 20l8.2-8.2"/><path d="M10 3.8l10.2 10.2"/><path d="M15.6 2.9l5.5 5.5"/><circle cx="5.3" cy="18.7" r="1.2" fill="currentColor" stroke="none"/><path d="M4.2 12.6h2.2M11.4 4.2v2.2M18.2 19.8h2.2"/></svg>`,
  eraser: `<svg ${attrs}><path d="M3.8 16.2L13.9 6.1a2 2 0 012.8 0l3.2 3.2a2 2 0 010 2.8L10.7 21H6.2l-2.4-2.4z"/><path d="M9.4 11.1l5.8 5.8"/><path d="M11.4 21h8.8"/></svg>`,
  lasso: `<svg ${attrs}><path d="M12 3.2c4.9 0 8.8 2.6 8.8 5.9s-3.9 5.9-8.8 5.9S3.2 12.4 3.2 9.1 7.1 3.2 12 3.2z"/><path d="M9.4 14.7c-.7 2-.1 4.2 2.3 4.6 1.3.2 2.3-.4 2.9-1.3"/><path d="M17.5 17.8c1 .9 2.2 1.3 3.3 1.1"/></svg>`,
  shapes: `<svg ${attrs}><rect x="3.1" y="4.1" width="10.8" height="10.8" rx="1.2"/><circle cx="15.7" cy="15.5" r="5.3"/></svg>`,
  grid: `<svg ${attrs}><rect x="3" y="3" width="18" height="18" rx="2.2"/><path d="M3 9h18M3 15h18M9 3v18M15 3v18"/></svg>`,
  undo: `<svg ${attrs}><path d="M9.2 14.4L4 9.2l5.2-5.2"/><path d="M4 9.2h9.3a6 6 0 010 12h-3.5"/></svg>`,
  redo: `<svg ${attrs}><path d="M14.8 14.4L20 9.2l-5.2-5.2"/><path d="M20 9.2h-9.3a6 6 0 000 12h3.5"/></svg>`,
  sun: `<svg ${attrs}><circle cx="12" cy="12" r="4.1"/><path d="M12 2.6v2.2M12 19.2v2.2M4.4 4.4l1.6 1.6M18 18l1.6 1.6M2.6 12h2.2M19.2 12h2.2M4.4 19.6L6 18M18 6l1.6-1.6"/></svg>`,
  moon: `<svg ${attrs}><path d="M20.4 14.3A8.6 8.6 0 019.7 3.6 8.7 8.7 0 1020.4 14.3z"/></svg>`,
  sync: `<svg ${attrs}><path d="M20.2 8.4A8.2 8.2 0 005.6 5.2L3.2 7.6"/><path d="M3.2 3.4v4.2h4.2"/><path d="M3.8 15.6a8.2 8.2 0 0014.6 3.2l2.4-2.4"/><path d="M20.8 20.6v-4.2h-4.2"/></svg>`,
  finger: `<svg ${attrs}><path d="M9 12.4V5.7a1.55 1.55 0 013.1 0v6.1"/><path d="M12.1 11.6V8.2a1.55 1.55 0 013.1 0v3.7"/><path d="M15.2 12.2V9.9a1.5 1.5 0 013 0v4.5c0 3.4-2.3 6-5.6 6h-1c-1.9 0-3.3-.8-4.3-2.3l-2.6-3.7A1.55 1.55 0 016.9 12l1.8 1.7"/><path d="M9 9.5V7.4"/></svg>`,
};

export function svgIcon(name) {
  return ICONS[name] || ICONS.pen;
}
