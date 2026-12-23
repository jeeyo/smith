import plugin from 'tailwindcss/plugin';

/** @type {import('tailwindcss').Config} */

/*
 * Smith's palette, on pure black: neutral greys ("ink") for text, surfaces and lines, and six
 * colours for meaning. The scale runs from dark to light: use 50/100 for fills, 200/300 for
 * buttons, borders and lines, 400 for dots, 600/700 for text on them. The page is ink-25.
 *   mint     done, ready, success      lav    primary actions, focus, selection
 *   sky      work in progress           butter  waiting, needs you, warnings
 *   peach    review, merge              rose    failures, destructive actions
 */
const ink = {
  0: '#0B0B0B',
  25: '#000000',
  50: '#121212',
  100: '#1C1C1C',
  200: '#2B2B2B',
  300: '#404040',
  400: '#8A8A8A',
  500: '#A0A0A0',
  600: '#B8B8B8',
  700: '#D0D0D0',
  800: '#E8E8E8',
  900: '#FAFAFA'
};

export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      colors: {
        ink,
        mint: { 50: '#07150E', 100: '#0D2418', 200: '#143826', 300: '#1F5639', 400: '#3FB57C', 500: '#5CC993', 600: '#7AD9A9', 700: '#A3E8C5' },
        lav: { 50: '#0F0C1B', 100: '#1D1735', 200: '#322659', 300: '#48377F', 400: '#8F78E0', 500: '#A593EA', 600: '#BBACF2', 700: '#D8CFFA' },
        sky: { 50: '#07121C', 100: '#0C2033', 200: '#13324F', 300: '#1D4C78', 400: '#4C9FE0', 500: '#6CB3EA', 600: '#8CC5F1', 700: '#B3DAF8' },
        butter: { 50: '#171203', 100: '#282006', 200: '#40330A', 300: '#625010', 400: '#E0B92F', 500: '#E8C64F', 600: '#EFD372', 700: '#F6E3A0' },
        peach: { 50: '#190D06', 100: '#2C180C', 200: '#472713', 300: '#6B3B1D', 400: '#E88A58', 500: '#EE9F75', 600: '#F3B594', 700: '#F8CFB8' },
        rose: { 50: '#1A080D', 100: '#2F0F18', 200: '#4B1826', 300: '#712539', 400: '#EA6381', 500: '#F07F98', 600: '#F59DB1', 700: '#FAC0CD' }
      },
      fontFamily: {
        sans: ['Inter', '-apple-system', 'BlinkMacSystemFont', '"Segoe UI"', 'sans-serif'],
        mono: ['"JetBrains Mono"', 'ui-monospace', 'SFMono-Regular', 'Menlo', 'monospace']
      },
      // A shadow cannot be seen on black, so raised surfaces get a hairline.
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
