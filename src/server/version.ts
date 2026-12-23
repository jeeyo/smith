// By name, so that the bundler leaves the rest of package.json out of the app.
import { version } from '../../package.json';

/** Smith's version, as in package.json. */
export const VERSION: string = version;
