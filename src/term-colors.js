/**
 * ANSI colours for terminal output (replaces picocolors; same API for the styles we use).
 * Colour is on for a TTY (or CI / FORCE_COLOR / --color) and off for NO_COLOR / --no-color.
 */
const argv = process.argv || [];
const env = process.env || {};

export const isColorSupported =
  !(env.NO_COLOR || argv.includes('--no-color')) &&
  !!(env.FORCE_COLOR || argv.includes('--color') || process.platform === 'win32'
    || (process.stdout?.isTTY && env.TERM !== 'dumb') || env.CI);

function style(open, close, replace = open) {
  if (!isColorSupported) return (input) => String(input);
  return (input) => {
    const s = String(input);
    // Re-open the outer style after any nested style closes it (e.g. bold inside dim).
    let i = s.indexOf(close, open.length);
    let body = s;
    if (i !== -1) {
      let out = '';
      let last = 0;
      while (i !== -1) {
        out += s.slice(last, i) + replace;
        last = i + close.length;
        i = s.indexOf(close, last);
      }
      body = out + s.slice(last);
    }
    return open + body + close;
  };
}

const pc = {
  isColorSupported,
  bold: style('\x1b[1m', '\x1b[22m', '\x1b[22m\x1b[1m'),
  dim: style('\x1b[2m', '\x1b[22m', '\x1b[22m\x1b[2m'),
  red: style('\x1b[31m', '\x1b[39m'),
  green: style('\x1b[32m', '\x1b[39m'),
  yellow: style('\x1b[33m', '\x1b[39m'),
  blue: style('\x1b[34m', '\x1b[39m'),
  cyan: style('\x1b[36m', '\x1b[39m'),
};

export default pc;
