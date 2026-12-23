import { defineConfig } from 'vitest/config';

/**
 * The validation suite checks Smith against what the README and docs/designs/peer-board.md
 * promise. It is separate from `npm test`: a failure here is a broken promise to fix, not
 * necessarily a regression. Run it with `npm run test:validation`.
 */
export default defineConfig({
  test: {
    include: ['tests/validation/**/*.validation.ts'],
    testTimeout: 30_000,
    hookTimeout: 30_000
  }
});
