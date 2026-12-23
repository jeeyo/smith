import plugin from 'tailwindcss/plugin';

/** @type {import('tailwindcss').Config} */

/*
 * Smith's palette, "Aurora" from Good Company Color Palettes: green on near-black.
 * "ink" is text, surfaces and lines; six colours carry meaning. The page
 * (ink-25), text (ink-900), jade-400, jade-200 and plum-400 are its five colours; the rest
 * is derived from them, at a like lightness for every colour. The scale runs from dark to
 * light: use 50/100 for fills, 200/300 for borders and lines, 400 for dots, 600/700 for text.
 *   jade     primary actions, focus, selection. A primary button is jade-400 with ink-25 text.
 *   moss     done, ready, success      sky     work in progress
 *   plum     review, merge             butter  waiting, needs you, warnings
 *   rose     failures, destructive actions
 */
const ink = {
  0: '#122022',
  25: '#0C1A1C',
  50: '#182627',
  100: '#223031',
  200: '#2B393A',
  300: '#3F4D4E',
  400: '#929F9D',
  500: '#9FACA9',
  600: '#B2BFBB',
  700: '#C6D2CE',
  800: '#DAE6E1',
  900: '#E9F5EF'
};

export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      colors: {
        ink,
        jade: { 50: '#11251C', 100: '#113425', 200: '#1F4D4A', 300: '#036946', 400: '#45D69B', 500: '#52C996', 600: '#80D8AE', 700: '#B2E8CC' },
        moss: { 50: '#162514', 100: '#1C3318', 200: '#234A1D', 300: '#2E6725', 400: '#5BB74C', 500: '#77C76A', 600: '#97D68D', 700: '#BEE6B7' },
        sky: { 50: '#14222C', 100: '#182F3F', 200: '#1C445D', 300: '#235E83', 400: '#49A8E4', 500: '#69B9EE', 600: '#8ECBF6', 700: '#B8DFFB' },
        plum: { 50: '#251C2F', 100: '#342543', 200: '#4B3263', 300: '#69448A', 400: '#C78BFF', 500: '#C894FA', 600: '#D6AEFF', 700: '#E5CEFF' },
        butter: { 50: '#271F0E', 100: '#372B0D', 200: '#513C05', 300: '#6F5300', 400: '#D7A623', 500: '#E4B955', 600: '#F0CE83', 700: '#FDE7B8' },
        rose: { 50: '#30181B', 100: '#451F25', 200: '#652933', 300: '#8E3646', 400: '#F66881', 500: '#FF8496', 600: '#FEA6B0', 700: '#FEC9CE' }
      },
      fontFamily: {
        sans: ['Inter', '-apple-system', 'BlinkMacSystemFont', '"Segoe UI"', 'sans-serif'],
        mono: ['"JetBrains Mono"', 'ui-monospace', 'SFMono-Regular', 'Menlo', 'monospace']
      },
      // A shadow can hardly be seen on a dark page, so raised surfaces get a hairline.
      boxShadow: {
        soft: `0 0 0 1px ${ink[200]}`,
        float: `0 0 0 1px ${ink[300]}, 0 16px 48px #000`
      },
      // Corners are nearly square. rounded-full is for dots, spinners and nothing else.
      borderRadius: {
        sm: '1px',
        DEFAULT: '2px',
        md: '2px',
        lg: '3px',
        xl: '4px',
        '2xl': '4px'
      }
    }
  },
  plugins: [
    // How much room the session view has, which the window does not tell: the sidebar and a
    // terminal at the right take some of it. GoalChat measures it and sets data-room.
    plugin(({ addVariant }) => {
      addVariant('wide', '[data-room~="wide"] &');
      addVariant('roomy', '[data-room~="roomy"] &');
    })
  ]
};
