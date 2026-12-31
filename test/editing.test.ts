import { test, expect, describe } from "bun:test";
import { URI } from "vscode-uri";
import { host, TextDocument } from "./vscode";
import { loadWebviewScript } from "./webview";
const CsvText = require('../out/csv-text.js');

// Connects the shipped grid script to the real extension code and an in-memory
// document. Only the grid drawing library is replaced.
async function open(text: string, settings = {}) {
    const CsvDocumentView = (await import('../src/csvDocumentView')).default;
    host.settings = {
        separator: ',', quoteMark: '"', hasHeaders: true, commentCharacter: '#', skipComments: false,
        formatValues: 'never', lineNumbers: 'none', ...settings
    };
    host.messages = [];
    host.listeners = [];
    const document = host.document = new TextDocument(URI.file('/a.csv'), text);
    const received: any[] = [], sent: any[] = [];
    const view: any = new CsvDocumentView({ extensionUri: URI.file('/'), workspaceState: { get: () => null, update() { } } } as any, document.uri);
    view.languageId = 'csv';
    view.panel = {
        onDidDispose() { },
        webview: {
            asWebviewUri: (u: any) => u, postMessage: (m: any) => sent.forEach(fn => fn({ data: m })),
            onDidReceiveMessage: (fn: any, self: any) => { received.push(fn.bind(self)); }
        }
    };
    view.initialize();
    view.enableEditing(document);

    const grid: any = { rows: [], hidden: new Set(), selected: [], editing: null, columns: [], copied: '' };
    const element = (): any => new Proxy({ style: {}, classList: { add() { } } }, {
        get: (t: any, k) => k in t ? t[k] : k === 'offsetHeight' ? 0 : k === 'parentNode' ? null : () => element(),
        set: (t: any, k, v) => { t[k] = v; return true; }
    });
    let options: any;
    const api = {
        setGridOption(name: string, value: any) { if (name === 'rowData') grid.rows = value; },
        getSelectedNodes: () => grid.selected.map((data: any) => ({ data, displayed: !grid.hidden.has(data) })),
        getSelectedRows: () => grid.selected, getFocusedCell: () => null,
        getEditingCells: () => grid.editing ? [{}] : [],
        stopEditing(cancel: boolean) { const commit = grid.editing; grid.editing = null; if (!cancel && commit) commit(); },
        getColumnState: () => [], getFilterModel: () => ({}), getColumns: () => grid.columns, forEachNodeAfterFilter() { }, hideOverlay() { }
    };
    const page: any = loadWebviewScript('csv.js', {
        CsvText, setTimeout: (fn: any, ms: number) => ms === 0 ? fn() : 0,
        getOptions: () => view.getOptions(), ignoreState: () => true,
        document: { getElementById: () => element(), createElement: element, body: element(), addEventListener() { } },
        navigator: { clipboard: { writeText: (t: string) => { grid.copied = t; return new Promise(() => { }); } } },
        window: { addEventListener: (_: any, fn: any) => sent.push(fn) },
        // Messages cross to the extension as JSON.
        acquireVsCodeApi: () => ({ postMessage: (m: any) => received.forEach(fn => fn(JSON.parse(JSON.stringify(m)))), getState() { }, setState() { } }),
        agGrid: { createGrid: (_: any, o: any) => { options = o; return api; } }
    });
    page.handleEvents();
    page.initPage();
    options.onGridReady();
    const settle = async () => { await new Promise(resolve => setTimeout(resolve, 0)); await view._pending; await new Promise(resolve => setTimeout(resolve, 0)); };
    await settle();

    const commit = (row: any, col: string, value: string) => () => {
        const oldValue = row[col];
        row[col] = value;
        options.onCellValueChanged({ column: { getColId: () => col }, data: row, newValue: value, oldValue });
    };
    return {
        document, settle, grid, page, columnDefaults: options.defaultColDef,
        text: () => document.getText(),
        edit: (row: any, col: string, value: string) => commit(row, col, value)(),
        type: (row: any, col: string, value: string) => { grid.editing = commit(row, col, value); },
        remove: (...rows: any[]) => { grid.selected = rows; options.onCellKeyDown({ event: { key: 'Delete' } }); grid.selected = []; }
    };
}

describe('editing a CSV document', function() {
    test('changes the right row, wherever it is', async function() {
        const e = await open('# note\n"id\nnumber",v\n1,"a\nb"\n# note\n2,x\n3,y', { skipComments: true });
        e.edit(e.grid.rows[0], 'B', 'one\ntwo\nthree');
        e.edit(e.grid.rows[1], 'B', 'X, "x"');
        e.edit(e.grid.rows[2], 'B', 'Y');
        await e.settle();
        expect(e.text()).toBe('# note\n"id\nnumber",v\n1,"one\ntwo\nthree"\n# note\n2,"X, ""x"""\n3,Y');
        expect(host.messages).toEqual([]);
    });

    test('deletes first, middle, last and all rows', async function() {
        for (const [text, pick, result] of [
            ['h\n1\n2\n3\n', [0], 'h\n2\n3\n'], ['h\n1\n2\n3\n', [1], 'h\n1\n3\n'], ['h\n1\n2\n3\n', [2, 0], 'h\n2\n'],
            ['h\n1\n2\n3', [2], 'h\n1\n2'], ['h\n1\n2\n3', [0, 2], 'h\n2'], ['h\n1\n2\n3', [0, 1, 2], 'h'], ['h\r\n1\r\n2', [1], 'h\r\n1']
        ] as [string, number[], string][]) {
            const e = await open(text);
            e.remove(...pick.map(i => e.grid.rows[i]));
            await e.settle();
            expect(e.text()).toBe(result);
            expect(host.messages).toEqual([]);
        }
    });

    test('an open editor never writes to another row when the file changes', async function() {
        const e = await open('id,done\n1,no\n2,no\n3,no\n');
        e.type(e.grid.rows[1], 'B', 'yes');
        host.change('id,done\n0,no\n1,no\n2,no\n3,no\n');
        await e.settle();
        expect(e.text()).toBe('id,done\n0,no\n1,no\n2,no\n3,no\n');
        expect(host.messages.join()).toContain('edit was not saved');
    });

    test('saving keeps an open editor and what was typed', async function() {
        const e = await open('id,v\n1,a\n2,b\n');
        e.type(e.grid.rows[1], 'B', 'typed');
        host.save();
        await e.settle();
        expect(e.grid.editing).not.toBeNull();
        e.grid.editing();
        await e.settle();
        expect(e.text()).toBe('id,v\n1,a\n2,typed\n');
        expect(host.messages).toEqual([]);
    });

    test('Delete on a selected row does not also clear the focused cell', async function() {
        const e = await open('id,v\n1,a\n');
        const suppressed = (key: string, editing = false) => e.columnDefaults.suppressKeyboardEvent({ editing, event: { key } });
        expect(suppressed('Delete')).toBe(false);
        e.grid.selected = [e.grid.rows[0]];
        expect(suppressed('Delete')).toBe(true);
        expect(suppressed('Delete', true)).toBe(false);
        expect(suppressed('x')).toBe(false);
    });

    test('an edit or deletion is refused if the row is not the one shown', async function() {
        for (const act of ['edit', 'remove']) {
            const e = await open('id,done\n1,no\n2,no\n');
            const row = e.grid.rows[0];
            e.document.lines = ['id,done', '2,no', '1,no', ''];   // changed, but not announced yet
            if (act === 'edit') e.edit(row, 'B', 'yes'); else e.remove(row);
            await e.settle();
            expect(e.text()).toBe('id,done\n2,no\n1,no\n');
            expect(host.messages.join()).toContain('file changed');
            expect(e.grid.rows.map((r: any) => r.A)).toEqual(['2', '1']);
        }
    });

    test('rows hidden by a filter are not deleted', async function() {
        const e = await open('h\n1\n2\n');
        e.grid.hidden.add(e.grid.rows[0]);
        e.remove(e.grid.rows[0], e.grid.rows[1]);
        await e.settle();
        expect(e.text()).toBe('h\n1\n');
    });

    test('formatted numbers, short rows and sep= files can be edited', async function() {
        let e = await open('a,b,c\n1.50,"7\n",x\n2\n', { formatValues: 'always' });
        e.edit(e.grid.rows[0], 'C', 'y');
        e.edit(e.grid.rows[0], 'B', '8');
        e.edit(e.grid.rows[1], 'C', 'z');
        e.edit(e.grid.rows[1], 'B', 'w');
        await e.settle();
        expect(e.text()).toBe('a,b,c\n1.50,"8",y\n2,w,z\n');
        e = await open('sep=;\na;b\n1;2\n');
        e.edit(e.grid.rows[0], 'B', 'x;y');
        await e.settle();
        expect(e.text()).toBe('sep=;\na;b\n1;"x;y"\n');
        expect(host.messages).toEqual([]);
    });

    test('random edits and deletions match a simple model', async function() {
        let seed = 7;
        const random = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 65536) % n; };
        const word = () => Array.from({ length: random(5) }, () => ['a', '"', ',', '\n', ' ', '1', 'é', ';'][random(8)]).join('');
        const quote = (v: string) => '"' + v.replace(/"/g, '""') + '"';
        for (let n = 0; n < 300; n++) {
            const eol = random(2) ? '\n' : '\r\n', final = random(2) ? eol : '';
            const model = Array.from({ length: 1 + random(7) }, (_, i) => [String(i), word(), word()]);
            const e = await open(['"h\n1",b,c', ...model.map(r => r.map(quote).join(','))].join('\n').replace(/\n/g, eol) + final);
            for (let step = 0; step < 8 && model.length; step++) {
                const i = random(model.length), rows = e.grid.rows;
                if (random(4)) {
                    const col = 1 + random(2), value = word();
                    e.edit(rows[i], 'ABC'[col], value);
                    model[i][col] = value;
                } else {
                    const j = random(model.length);
                    e.remove(...new Set([rows[i], rows[j]]));
                    [...new Set([i, j])].sort((a, b) => b - a).forEach(k => model.splice(k, 1));
                }
                if (!random(3)) await e.settle();
            }
            await e.settle();
            expect(host.messages).toEqual([]);
            expect(e.page.parseContent(e.text()).data.map((r: any) => [r.A, r.B, r.C].map(v => v.replace(/\r\n/g, '\n')))).toEqual(model);
        }
    });
});

test('copied rows keep line breaks inside their cell', async function() {
    const e = await open('a,b\n1,"x\ny"\n2,z\n');
    e.grid.selected = e.grid.rows;
    e.grid.columns = ['A', 'B'].map(id => ({ getColId: () => id }));
    e.page.copyRowsToClipboard();
    expect(e.grid.copied).toBe('1\t"x\ny"\n2\tz');
});
