// theme.js: the papaya palette for charts, and the logo. (Page colors live in styles.css.)
// Chart colors were picked to stay apart from each other and to read against white (3:1 or better).
export const COLOR = {
  green: '#2f6b3b',       // papaya-leaf green
  papaya: '#e0701a',      // ripe papaya flesh
  brown: '#8a5a2b',       // earth
  gold: '#c78a0a',        // golden fruit
  sage: '#6f9a4f',
  terracotta: '#b5472f',
  olive: '#7a7a1f',
  plum: '#7b4a7a',
  grey: '#8a8f7f',
  danger: '#b42318',
  papayaTint: '#f2b891',  // soft orange for background bars
  greenTint: '#b7d3a3'
};

// Series colors for charts with many lines or bars (products, categories).
export const PALETTE = [COLOR.green, COLOR.papaya, COLOR.brown, COLOR.gold, COLOR.sage, COLOR.terracotta, COLOR.olive, COLOR.plum, COLOR.grey];

export const CHANNEL_COLORS = { B2C: COLOR.green, B2B2C: COLOR.papaya, B2B: COLOR.brown, INTERNAL: COLOR.grey };

/** A papaya cut in half: orange flesh, dark seeds, a green leaf. */
export function logoSvg(size = 26) {
  return `<svg class="logo" viewBox="0 0 32 32" width="${size}" height="${size}" aria-hidden="true">
    <path d="M22.5 3.2c2.6.2 4.6 1.5 5.7 3.7-2.7.5-5-.3-5.7-3.7z" fill="#7fb35c"/>
    <g transform="rotate(25 16 18)">
      <ellipse cx="16" cy="18" rx="9" ry="13" fill="#e0701a"/>
      <ellipse cx="16" cy="18.5" rx="6.2" ry="10.4" fill="#ffb15e"/>
      <g fill="#2b2a1e"><circle cx="14" cy="14" r="1.25"/><circle cx="17.6" cy="15.6" r="1.25"/><circle cx="14.6" cy="18.4" r="1.25"/><circle cx="17.8" cy="20.6" r="1.25"/><circle cx="15.2" cy="23" r="1.1"/></g>
    </g></svg>`;
}
