import { test, expect, describe } from "bun:test";
import { loadWebviewScript } from "./webview";
const XLSX = require('../out/xlsx.full.min.js');

function workbook(cells, date1904) {
    const ws = {};
    Object.keys(cells).forEach(function(ref) { ws[ref] = cells[ref]; });
    ws['!ref'] = 'A1:Z' + Math.max(...Object.keys(cells).map(ref => parseInt(ref.slice(1))));
    const wb = { SheetNames: ['Data'], Sheets: { Data: ws }, Workbook: { WBProps: { date1904: !!date1904 } } };
    return XLSX.write(wb, { type: 'array', bookType: 'xlsx' });
}

// Opens a file the way VS Code does and returns the grid plus sent messages.
function open(bytes) {
    const listeners = [], messages = [], grids = [], shown = [];
    const element = () => ({ style: {}, addEventListener() {}, appendChild(child) { shown.push(child.textContent); }, offsetHeight: 32 });
    const ctx = loadWebviewScript('excel.js', {
        XLSX,
        document: { getElementById: element, createElement: element },
        window: { addEventListener: (_, fn) => listeners.push(fn), innerHeight: 600 },
        getOptions: () => ({ uri: 'file:///a.xlsx', previewUri: 'file:///a.xlsx', state: null, maxColumnWidth: 300 }),
        acquireVsCodeApi: () => ({ postMessage: m => messages.push(m), getState: () => null, setState() {} }),
        agGrid: { createGrid: (_, o) => { grids.push(o); return { destroy() {}, autoSizeAllColumns() {}, getColumns: () => [] }; } }
    });
    ctx.handleEvents();
    ctx.initPage();
    const send = data => listeners.forEach(fn => fn({ data }));
    send({ refresh: true, content: bytes });
    return { grid: grids[grids.length - 1], messages, send, shown };
}

describe('Excel viewer', function() {
    test('cells cannot be edited', function() {
        const { grid } = open(workbook({ A1: { t: 'n', v: 1 } }));
        expect(grid.defaultColDef.editable).toBe(false);
        expect(grid.columnDefs.some(c => c.editable)).toBe(false);
    });

    test('never hands workbook bytes back to be saved', function() {
        const { messages, send } = open(workbook({ A1: { t: 'n', v: 1 } }));
        const before = messages.length;
        send({ type: 'getData', requestId: 1 });
        expect(messages.length).toBe(before);
    });

    function firstCell(cell, date1904) {
        return open(workbook({ A1: cell }, date1904)).grid.rowData[0].A;
    }

    test('error values are visible', function() {
        expect(firstCell({ t: 'e', v: 42, w: '#N/A' })).toBe('#N/A');
    });

    test('a damaged file shows a message', function() {
        const { grid, shown } = open(Buffer.from('PK\x03\x04garbage'.repeat(30), 'latin1'));
        expect(grid).toBeUndefined();
        expect(shown.join()).toContain('could not be read');
    });

    test('a password-protected file says so', function() {
        const cfb = XLSX.CFB.utils.cfb_new();
        XLSX.CFB.utils.cfb_add(cfb, '/EncryptedPackage', Buffer.alloc(64));
        XLSX.CFB.utils.cfb_add(cfb, '/EncryptionInfo', Buffer.from([4, 0, 4, 0, 64, 0, 0, 0]));
        const { shown } = open(XLSX.CFB.write(cfb, { type: 'buffer' }));
        expect(shown.join()).toContain('password-protected');
    });

    test('dates are shown as dates', function() {
        expect(firstCell({ t: 'n', v: 46023, z: 'm/d/yy' })).toBe('2026-01-01');
        expect(firstCell({ t: 'n', v: 46023, z: 'dd/mm/yyyy' })).toBe('2026-01-01');
    });

    test('times, date-times and durations are readable', function() {
        expect(firstCell({ t: 'n', v: 46023.5, z: 'yyyy-mm-dd hh:mm' })).toBe('2026-01-01 12:00:00');
        expect(firstCell({ t: 'n', v: 0.25, z: 'hh:mm' })).toBe('06:00:00');
        expect(firstCell({ t: 'n', v: 1.5, z: '[h]:mm' })).toBe('36:00');
    });

    test('every second of a day is shown exactly', function() {
        const { formatDateCell } = loadWebviewScript('excel.js', { XLSX });
        const two = n => String(n).padStart(2, '0');
        for (let s = 0; s < 86400; s++) {
            const time = two(Math.floor(s / 3600)) + ':' + two(Math.floor(s / 60) % 60) + ':' + two(s % 60);
            const shown = formatDateCell({ v: 46023 + s / 86400, z: 'yyyy-mm-dd hh:mm' }, false);
            if (shown !== (s ? '2026-01-01 ' + time : '2026-01-01')) throw new Error(time + ' shown as ' + shown);
        }
    });

    test('date edge cases', function() {
        expect(firstCell({ t: 'n', v: 46023.38194097222, z: 'yyyy-mm-dd hh:mm' })).toBe('2026-01-01 09:10:00');
        expect(firstCell({ t: 'n', v: 1.5, z: 'h:mm' })).toBe('12:00:00');
        expect(firstCell({ t: 'n', v: 0.5, z: '[$-de-DE]h:mm' })).toBe('12:00:00');
        expect(firstCell({ t: 'n', v: 0.5, z: '[Red]h:mm' })).toBe('12:00:00');
        expect(firstCell({ t: 'n', v: 46023, z: 'mmm' })).toBe('2026-01-01');
        expect(firstCell({ t: 'n', v: 3000000, z: 'yyyy-mm-dd' })).toBe(3000000);
        expect(firstCell({ t: 'n', v: 2958465, z: 'yyyy-mm-dd' })).toBe('9999-12-31');
    });

    test('a sheet that does not start at A1 keeps its dates', function() {
        const ws = { C5: { t: 's', v: 'due' }, D5: { t: 'n', v: 46023, z: 'yyyy-mm-dd' }, '!ref': 'C5:D5' };
        const bytes = XLSX.write({ SheetNames: ['S'], Sheets: { S: ws } }, { type: 'array', bookType: 'xlsx' });
        expect(open(bytes).grid.rowData).toEqual([{ A: 'due', B: '2026-01-01' }]);
    });

    test('workbooks using the 1904 date system are not four years off', function() {
        expect(firstCell({ t: 'n', v: 46023 - 1462, z: 'yyyy-mm-dd' }, true)).toBe('2026-01-01');
    });

    test('ordinary numbers and currency stay numbers', function() {
        expect(firstCell({ t: 'n', v: 46023 })).toBe(46023);
        expect(firstCell({ t: 'n', v: 10.5, z: '0.00' })).toBe(10.5);
        expect(firstCell({ t: 'n', v: 10.5, z: '[Red]"$"0.00' })).toBe(10.5);
    });
});
