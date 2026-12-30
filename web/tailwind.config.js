/** @type {import('tailwindcss').Config} */
export default {
  darkMode: ['class', '[data-theme="dark"]'],
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    borderRadius: {
      none: '0',
      xs: 'var(--r-xs)',
      sm: 'var(--r-sm)',
      md: 'var(--r-md)',
      lg: 'var(--r-lg)',
      xl: 'var(--r-xl)',
      '2xl': 'var(--r-2xl)',
      full: '9999px',
    },
    spacing: {
      0: '0',
      px: '1px',
      1: 'var(--s-1)',
      2: 'var(--s-2)',
      3: 'var(--s-3)',
      4: 'var(--s-4)',
      5: 'var(--s-5)',
      6: 'var(--s-6)',
      8: 'var(--s-8)',
      10: 'var(--s-10)',
    },
    extend: {
      colors: {
        bg: 'var(--bg)',
        surface: 'var(--surface)',
        card: 'var(--card-solid)',
        fg: 'var(--fg)',
        muted: 'var(--fg-muted)',
        line: 'var(--line-strong)',
        primary: 'var(--primary)',
        success: 'var(--success)',
        warning: 'var(--warning)',
        danger: 'var(--danger)',
      },
      fontFamily: {
        sans: ['-apple-system', 'BlinkMacSystemFont', '"Segoe UI"', '"Microsoft YaHei"', '"PingFang SC"', '"Hiragino Sans GB"', 'sans-serif'],
      },
    },
  },
  corePlugins: {
    // Disable preflight to guarantee zero :where() output on Chrome 84 (base reset lives in src/styles/index.css).
    preflight: false,
    // No aspect-ratio (Chrome 88) and no container queries.
    aspectRatio: false,
    container: false,
  },
}
