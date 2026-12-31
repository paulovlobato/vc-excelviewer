// A small stand-in for the parts of the VS Code API the CSV editor uses. Import
// it before any file under src/. Documents follow VS Code's rules: one line
// ending per file, and edits in one WorkspaceEdit may not overlap.
import { mock } from "bun:test";
import { URI } from "vscode-uri";

export class Position {
    constructor(public line: number, public character: number) { }
}

const before = (a: Position, b: Position) => a.line < b.line || (a.line === b.line && a.character < b.character);

export class Range {
    start: Position;
    end: Position;
    constructor(a: any, b: any, c?: number, d?: number) {
        this.start = typeof a === 'number' ? new Position(a, b) : a;
        this.end = typeof a === 'number' ? new Position(c!, d!) : b;
        if (before(this.end, this.start)) [this.start, this.end] = [this.end, this.start];
    }
    union(o: Range) {
        return new Range(before(o.start, this.start) ? o.start : this.start, before(this.end, o.end) ? o.end : this.end);
    }
}

class WorkspaceEdit {
    edits: [Range, string][] = [];
    replace(_uri: any, range: Range, text: string) { this.edits.push([range, text]); }
    delete(uri: any, range: Range) { this.replace(uri, range, ''); }
}

export class TextDocument {
    languageId = 'csv';
    eol: number;
    lines: string[];
    constructor(public uri: URI, text: string) {
        this.eol = text.includes('\r\n') ? 2 : 1;
        this.lines = text.split(/\r\n|\r|\n/);
    }
    get newline() { return this.eol === 2 ? '\r\n' : '\n'; }
    get lineCount() { return this.lines.length; }
    lineAt(n: number) {
        if (this.lines[n] === undefined) throw new Error('Illegal value for `line`');
        return { text: this.lines[n], range: new Range(n, 0, n, this.lines[n].length) };
    }
    private offset(p: Position) {
        if (p.line >= this.lines.length) return this.getText().length;
        const above = this.lines.slice(0, p.line).reduce((sum, line) => sum + line.length + this.newline.length, 0);
        return above + Math.min(p.character, this.lines[p.line].length);
    }
    getText(range?: Range) {
        const text = this.lines.join(this.newline);
        return range ? text.slice(this.offset(range.start), this.offset(range.end)) : text;
    }
    apply(edits: [Range, string][]) {
        let text = this.getText(), limit = Infinity;
        edits.map(([r, t]) => [this.offset(r.start), this.offset(r.end), t] as [number, number, string])
            .sort((a, b) => b[0] - a[0]).forEach(([start, end, t]) => {
                if (end > limit) throw new Error('Overlapping ranges are not allowed');
                limit = start;
                text = text.slice(0, start) + t + text.slice(end);
            });
        this.lines = text.split(/\r\n|\r|\n/);
    }
}

export const host = {
    settings: {} as Record<string, any>,
    document: null as unknown as TextDocument,
    messages: [] as string[],
    listeners: [] as ((e: any) => void)[],
    // Another editor or program changes the file.
    change(text: string) {
        host.document.lines = text.split(/\r\n|\r|\n/);
        host.listeners.slice().forEach(fn => fn({ document: host.document, contentChanges: [{}] }));
    },
    // VS Code reports a save as a change event without any changes.
    save() {
        host.listeners.slice().forEach(fn => fn({ document: host.document, contentChanges: [] }));
    }
};

const say = async (message: string) => { host.messages.push(message); };
mock.module('vscode', () => ({
    Position, Range, WorkspaceEdit, ViewColumn: {}, EndOfLine: { LF: 1, CRLF: 2 }, Uri: { joinPath: (u: URI) => u },
    window: { showWarningMessage: say, showErrorMessage: say, showInformationMessage: say },
    workspace: {
        textDocuments: [],
        getConfiguration: () => ({ get: (name: string) => host.settings[name] }),
        onDidChangeTextDocument: (fn: any, self: any) => { host.listeners.push(fn.bind(self)); },
        openTextDocument: async () => host.document,
        applyEdit: async (edit: WorkspaceEdit) => {
            await Promise.resolve();
            host.document.apply(edit.edits);
            host.listeners.slice().forEach(fn => fn({ document: host.document, contentChanges: [{}] }));
            return true;
        }
    }
}));
