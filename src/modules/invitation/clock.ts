// Request-time clock for server-rendered invitation views. Keeping the read in
// a domain helper lets the page pass one consistent timestamp to both the
// relationship section and the pure invitation display helpers.
export function requestTime(): number {
  return Date.now();
}
