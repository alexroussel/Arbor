/**
 * Terminal events that arrive before `terminalOpen` has returned the terminal's id.
 *
 * A shell can print before the page learns its id, and that first output matters: on Windows
 * ConPTY starts by asking for the cursor position (`ESC [ 6 n`) and the shell waits for the
 * answer, so dropping it leaves an empty terminal that never shows a prompt. Events are kept
 * here per id and replayed once the session knows its id.
 */
export class EarlyEvents {
  private output = new Map<number, string[]>();
  private exits = new Map<number, number | null>();
  private size = 0;

  /** At most this many characters are kept in all (output of unknown terminals is dropped). */
  constructor(private readonly limit = 1 << 20) {}

  addOutput(id: number, data: string) {
    if (this.size + data.length > this.limit) return;
    this.size += data.length;
    const chunks = this.output.get(id);
    if (chunks) chunks.push(data);
    else this.output.set(id, [data]);
  }

  addExit(id: number, code: number | null) {
    this.exits.set(id, code);
  }

  /** Takes what arrived for `id`: its output so far and, if it already ended, its exit code. */
  take(id: number): { output: string; exited: boolean; code: number | null } {
    const chunks = this.output.get(id) ?? [];
    const output = chunks.join("");
    this.size -= output.length;
    this.output.delete(id);
    const exited = this.exits.has(id);
    const code = this.exits.get(id) ?? null;
    this.exits.delete(id);
    return { output, exited, code };
  }
}
