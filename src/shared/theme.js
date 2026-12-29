/**
 * src/shared/theme.js
 *
 * The look of every Boyle surface: soft pale panels, raised buttons, pressed-in
 * tracks, Geist type and one orange accent. The player and the resume banner
 * use this string in their shadow roots. The toolbar menu and the settings
 * page use the same values from theme.css (test/theme.test.mjs checks that
 * both files agree).
 *
 * There is one light look on purpose. Raised and pressed-in shapes need a pale
 * surface that both a light and a dark shadow can show on.
 */

export const THEME_VARS = `
  --boyle-surface: #e3e7ed;
  --boyle-panel: linear-gradient(145deg, #f3f5f7 0%, #e6e9ef 48%, #dae0ea 100%);
  --boyle-key: linear-gradient(145deg, #f8f9fb, #e4e8ee);
  --boyle-text: #282d32;
  --boyle-muted: #59616d;
  --boyle-accent: #ff7440;
  --boyle-accent-ink: #c43e0a;
  --boyle-danger: #b3261e;
  --boyle-raised: 5px 5px 12px rgba(150, 162, 184, 0.5), -4px -4px 10px rgba(255, 255, 255, 0.9);
  --boyle-raised-sm: 2px 3px 6px rgba(150, 162, 184, 0.55), -2px -2px 5px rgba(255, 255, 255, 0.9);
  --boyle-pressed: inset 3px 3px 7px rgba(150, 162, 184, 0.45), inset -3px -3px 7px rgba(255, 255, 255, 0.85);
  --boyle-sans: 'Boyle Geist', system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif;
  --boyle-mono: 'Boyle Geist Mono', ui-monospace, Menlo, Consolas, monospace;
  --boyle-ease-out: cubic-bezier(0.23, 1, 0.32, 1);
`;
