/** Reads the unified diff of one file, as `git diff` prints it. */

export interface PatchLine {
  kind: 'add' | 'del' | 'same';
  /** Line numbers before and after the change. */
  old?: number;
  new?: number;
  text: string;
  /** The file ends here without a line break. */
  noNewline?: boolean;
}

export interface PatchHunk {
  /** What git names as the surrounding function or heading, if anything. */
  context: string;
  lines: PatchLine[];
}

export interface Patch {
  binary: boolean;
  hunks: PatchHunk[];
}

export function parsePatch(text: string): Patch {
  const hunks: PatchHunk[] = [];
  let hunk: PatchHunk | undefined;
  let oldLine = 0;
  let newLine = 0;
  let binary = false;
  // A final line break ends the last line and does not start another.
  for (const line of text.replace(/\n$/, '').split('\n')) {
    const start = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@ ?(.*)$/);
    if (start) {
      oldLine = Number(start[1]);
      newLine = Number(start[2]);
      hunk = { context: start[3], lines: [] };
      hunks.push(hunk);
    } else if (!hunk) {
      // Header lines, until the first hunk. After it, "---" is a removed line and not a header.
      if (/^Binary files .* differ$/.test(line)) binary = true;
    } else if (line.startsWith('+')) {
      hunk.lines.push({ kind: 'add', new: newLine++, text: line.slice(1) });
    } else if (line.startsWith('-')) {
      hunk.lines.push({ kind: 'del', old: oldLine++, text: line.slice(1) });
    } else if (line.startsWith('\\')) {
      const last = hunk.lines.at(-1);
      if (last) last.noNewline = true;
    } else {
      hunk.lines.push({ kind: 'same', old: oldLine++, new: newLine++, text: line.slice(1) });
    }
  }
  return { binary, hunks };
}
