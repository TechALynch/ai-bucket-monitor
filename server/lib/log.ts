// Console logger. The launcher redirects output to data/logs; nothing is sent anywhere else.
const stamp = () => new Date().toISOString();

export const log = {
  quiet: process.env.ABM_QUIET === '1',
  info(msg: string) {
    if (!this.quiet) console.log(`${stamp()} INFO  ${msg}`);
  },
  warn(msg: string) {
    if (!this.quiet) console.warn(`${stamp()} WARN  ${msg}`);
  },
  error(msg: string) {
    console.error(`${stamp()} ERROR ${msg}`);
  },
};
