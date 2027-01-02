/** Postgres: connection failures (class 08), shutdown/start (57P0x), too many connections, lost races that a repeat solves. Node: network. */
const CODES = /^(08\w{3}|57P0[1-5]|53300|40001|40P01|55P03|ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|EPIPE)$/;
/** `pg` reports these without a code. */
const MESSAGES = /^(connection terminated|timeout exceeded when trying to connect|client has encountered a connection error)/i;

/** True when the database could not be reached or was busy: the same request can succeed later. */
export function isDbUnavailable(e: unknown): boolean {
  if (!(e instanceof Error)) return false;
  if (e instanceof AggregateError) return e.errors.some(isDbUnavailable);
  return CODES.test(String((e as { code?: unknown }).code ?? '')) || MESSAGES.test(e.message);
}
