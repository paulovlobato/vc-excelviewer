import { test, expect, describe } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";
import { loadWebviewScript } from "./webview";
const CsvText = require('../out/csv-text.js');

const defaults = {
    separator: ',', quoteMark: '"', hasHeaders: true, commentCharacter: '#',
    skipComments: false, formatValues: 'never', numberFormat: 'g6'
};

function parse(text, options) {
    const ctx = loadWebviewScript('csv.js', { CsvText, getOptions: () => ({ ...defaults, ...options }) });
    const result = ctx.parseContent(text);
    const cells = row => result.bindings.map(b => row[b.binding]);
    return { rows: result.data.map(cells), headers: result.bindings.map(b => b.header), raw: result };
}
const rows = (text, options) => parse(text, options).rows;

describe('reading CSV', function() {
    test('the multi-line fixture has three rows', function() {
        expect(rows(readFileSync(join(__dirname, '../data/multiline.csv'), 'utf8'))).toEqual([
            ['1', 'First line\nSecond line', 'Contains, a comma'],
            ['2', 'Single line', 'Another note spanning\ntwo lines'],
            ['3', 'Quoted "value" inside', '']
        ]);
    });
    test('Windows line endings', function() {
        expect(rows('a,b\r\n1,"x\r\ny"\r\n2,z\r\n')).toEqual([['1', 'x\r\ny'], ['2', 'z']]);
    });
    test('a quote in the middle of a value is ordinary text', function() {
        expect(rows('a,b,c\n1,5" pipe,z')).toEqual([['1', '5" pipe', 'z']]);
    });
    test('a quote that is never closed does not swallow the rest of the file', function() {
        expect(rows('a,b\n1,"oops\n2,"x, y"\n3,z')).toEqual([['1', '"oops'], ['2', 'x, y'], ['3', 'z']]);
    });
    test('blank lines are kept in the middle and dropped at the end', function() {
        expect(rows('a\n1\n\n2\n')).toEqual([['1'], [''], ['2']]);
    });
    test('sep= line and escaped or regular-expression separators', function() {
        expect(rows('sep=|\na|b\n1|2')).toEqual([['1', '2']]);
        expect(rows('a|b\n1|2', { separator: '\\|' })).toEqual([['1', '2']]);
        expect(rows('a;b,c\n1,2;3', { separator: '[,;]' })).toEqual([['1', '2', '3']]);
        expect(rows('a\tb\n1\t2', { separator: '\t' })).toEqual([['1', '2']]);
    });
    test('comments are skipped but still counted as lines', function() {
        const { raw } = parse('# "note\na,b\n# x\n1,2\n', { skipComments: true });
        expect(raw.data.length).toBe(1);
        expect(raw.data[0].__line).toBe(3);
    });
    test('row positions allow for multi-line headers and values', function() {
        const { raw } = parse('"a\nb",c\n1,"x\ny"\n2,z\n');
        expect(raw.data.map(r => [r.__line, r.__lineCount])).toEqual([[2, 2], [4, 1]]);
        expect(raw.lines).toBe(6);
    });
    test('no quote mark', function() {
        expect(rows('a,b\n"1,2"', { quoteMark: '' })).toEqual([['"1', '2"']]);
    });
});

describe('writing a CSV cell', function() {
    const o = { separator: ',', quoteMark: '"' };
    // `old` is what the grid shows in that column; the rest of the row matches.
    const write = (record, col, value, old, opt = o) => {
        const shown = CsvText.parse(record, opt)[0].fields.map(f => f.text);
        if (col < shown.length) shown[col] = old;
        return CsvText.replaceField(record, col, value, shown, opt);
    };

    test('quotes and separators survive', function() {
        expect(write('1,abc,z', 1, '5" pipe, steel', 'abc').text).toBe('1,"5"" pipe, steel",z');
    });
    test('other fields keep their exact text', function() {
        expect(write('1, "a, b" ,"x",y', 3, 'Y', 'y').text).toBe('1, "a, b" ,"x",Y');
    });
    test('quoted fields stay quoted', function() {
        expect(write('1,"x"', 1, 'y', 'x').text).toBe('1,"y"');
    });
    test('missing fields are added', function() {
        expect(write('1', 2, 'x', undefined).text).toBe('1,,x');
        expect(write('1', 1, 'x', undefined, { separator: '\\|', quoteMark: '"' }).text).toBe('1|x');
    });
    test('refuses when the document no longer matches the grid', function() {
        expect(write('1,abc', 1, 'x', 'something else').error).toBe('moved');
        expect(write('1,abc\n2,def', 1, 'x', 'abc').error).toBe('moved');
        // The edited cell matches, but it is another row.
        expect(CsvText.replaceField('1,no', 1, 'yes', ['2', 'no'], o).error).toBe('moved');
    });
    test('refuses a value that cannot be stored without quotes', function() {
        expect(write('1,abc', 1, 'x,y', 'abc', { separator: ',', quoteMark: '' }).error).toBe('unwritable');
    });

    test('refuses when the separator pattern has no single written form', function() {
        expect(write('1', 1, 'x', undefined, { separator: '\\s+', quoteMark: '"' }).error).toBe('unwritable');
        expect(write('1', 1, 'x', undefined, { separator: '\\|\\|', quoteMark: '"' }).error).toBe('unwritable');
    });
    test('refuses when the change would alter a neighboring field', function() {
        expect(write('1; ', 2, 'x', undefined, { separator: '\\s*;', quoteMark: '"' }).error).toBe('unwritable');
    });
    test('missing fields reuse the separator the row already has', function() {
        expect(write('1||2', 2, 'x', undefined, { separator: '\\|\\|', quoteMark: '"' }).text).toBe('1||2||x');
        expect(write('1;2', 2, 'x', undefined, { separator: '[,;]', quoteMark: '"' }).text).toBe('1;2;x');
    });

    test('random edits always read back exactly and leave neighbors alone', function() {
        let seed = 42;
        const random = n => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
        const alphabet = ['a', 'é', ' ', '"', '""', ',', ';', '\n', '\r\n', '1', "'", '#', '|'];
        const word = () => Array.from({ length: random(6) }, () => alphabet[random(alphabet.length)]).join('');
        for (const separator of [',', ';', '\t', '\\|']) {
            const options = { separator, quoteMark: '"' };
            const read = text => CsvText.parse(text, options)[0].fields.map(f => f.text);
            for (let n = 0; n < 5000; n++) {
                let record = 'q,q,q,q'.replace(/,/g, separator === '\\|' ? '|' : separator);
                const expected = ['q', 'q', 'q', 'q'];
                for (let e = 0; e < 4; e++) {
                    const col = random(4), value = word();
                    const result = CsvText.replaceField(record, col, value, expected, options);
                    expect(result.error).toBeUndefined();
                    record = result.text;
                    expected[col] = value;
                    expect(read(record)).toEqual(expected);
                }
            }
        }
    });
});
