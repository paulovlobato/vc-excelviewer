// Reading and writing CSV text. Shared by the grid (out/csv.js) and by the
// extension code that edits the document (src/csvDocumentView.ts), so both
// always agree on where a field starts and ends.
(function(root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.CsvText = factory();
})(typeof self !== 'undefined' ? self : this, function() {
    'use strict';

    // The separator setting is a regular expression. Plain characters, escaped
    // characters such as \| and one-character classes such as [;] are common
    // enough to deserve a fast path.
    function createMatcher(separator) {
        var literal = null;
        if (separator.length === 1 && '+*?^$.()|[]{}\\'.indexOf(separator) < 0) literal = separator;
        else if (/^\\[^a-zA-Z0-9]$/.test(separator)) literal = separator[1];
        else if (separator === '\\t') literal = '\t';
        else if (/^\[[^\\^\]]\]$/.test(separator)) literal = separator[1];
        if (literal !== null) {
            return function(text, i) { return text[i] === literal ? 1 : 0; };
        }
        var regex = new RegExp(separator, 'y');
        return function(text, i) {
            regex.lastIndex = i;
            var match = regex.exec(text);
            return match ? match[0].length : 0;
        };
    }

    // Finds the closing quote for the quote at `open`, or -1.
    function findClose(text, open, quote, limit) {
        var i = open + 1;
        while (true) {
            i = text.indexOf(quote, i);
            if (i < 0 || i >= limit) return -1;
            if (text[i + 1] !== quote) return i;
            i += 2;
        }
    }

    function lineEnd(text, from) {
        var i = text.indexOf('\n', from);
        return i < 0 ? text.length : i;
    }

    function endsField(text, i, matcher) {
        while (text[i] === ' ' && matcher(text, i) === 0) i++;
        return i >= text.length || text[i] === '\n' || text[i] === '\r' || matcher(text, i) > 0;
    }

    // Reads one record starting at `pos`. Returns the raw [start, end) span of
    // every field, plus where the record ends and the next one starts.
    // `state.unclosed` is set once a quote is never closed; after that, quotes
    // may only span a single line so one typo cannot swallow the whole file.
    function readRecord(text, pos, matcher, quote, state) {
        var fields = [], start = pos, i = pos, atStart = true;
        while (i < text.length) {
            var ch = text[i];
            if (ch === '\n' || (ch === '\r' && text[i + 1] === '\n')) break;
            var length = matcher(text, i);
            if (length > 0) {
                fields.push({ start: start, end: i });
                i += length;
                start = i;
                atStart = true;
                continue;
            }
            if (atStart && quote && ch === quote) {
                var limit = state.unclosed ? lineEnd(text, i) : text.length;
                var close = findClose(text, i, quote, limit);
                if (close < 0) state.unclosed = true;
                // A value may only span lines if its closing quote really ends
                // the field; otherwise this is a stray quote on one line.
                else if (close < lineEnd(text, i) || endsField(text, close + 1, matcher)) i = close;
            }
            // Spaces may come before an opening quote.
            if (ch !== ' ') atStart = false;
            i++;
        }
        fields.push({ start: start, end: i });
        var next = i;
        if (i < text.length) next = text[i] === '\r' ? i + 2 : i + 1;
        return { fields: fields, end: i, next: next };
    }

    function isQuoted(raw, quote) {
        return !!quote && raw.length > 1 && raw[0] === quote &&
            findClose(raw, 0, quote, raw.length) === raw.length - 1;
    }

    function unquote(raw, quote) {
        return isQuoted(raw, quote)
            ? raw.slice(1, -1).split(quote + quote).join(quote)
            : raw;
    }

    function hasSeparator(value, matcher) {
        for (var i = 0; i < value.length; i++) if (matcher(value, i) > 0) return true;
        return false;
    }

    function countNewlines(text, start, end) {
        var count = 0;
        for (var i = text.indexOf('\n', start); i >= 0 && i < end; i = text.indexOf('\n', i + 1)) count++;
        return count;
    }

    // Returns [{ line, lineCount, fields: [{ raw, text, quoted }] }].
    // `skipLine(line)` may drop whole lines, such as comments.
    // `onFirstLine(line)` may return a new separator to use from line two on.
    function parse(text, options) {
        var matcher = createMatcher(options.separator);
        var quote = options.quoteMark, records = [], state = {}, pos = 0, line = 0;
        var hasNewline = true;
        while (pos < text.length || hasNewline) {
            var end = lineEnd(text, pos);
            var first = text.slice(pos, end > pos && text[end - 1] === '\r' ? end - 1 : end);
            var separator = line === 0 && options.onFirstLine ? options.onFirstLine(first) : null;
            if (separator) matcher = createMatcher(separator);
            if (separator || (options.skipLine && options.skipLine(first))) {
                hasNewline = end < text.length;
                pos = end + 1;
                line++;
                if (!hasNewline) break;
                continue;
            }
            var record = readRecord(text, pos, matcher, quote, state);
            var lineCount = countNewlines(text, pos, record.end) + 1;
            records.push({
                line: line,
                lineCount: lineCount,
                fields: record.fields.map(function(field) {
                    var raw = text.slice(field.start, field.end);
                    return { raw: raw, text: unquote(raw, quote), quoted: isQuoted(raw, quote) };
                })
            });
            hasNewline = record.next > record.end;
            pos = record.next;
            line += lineCount;
            if (!hasNewline) break;
        }
        return records;
    }

    // Turns a value into field text, quoting it only when needed.
    // Returns null if it needs quotes but quoting is turned off.
    function encode(value, matcher, quote, forceQuote) {
        var special = /[\r\n]/.test(value) || hasSeparator(value, matcher);
        if (!quote) return special ? null : value;
        if (!forceQuote && !special && value.indexOf(quote) < 0) return value;
        return quote + value.split(quote).join(quote + quote) + quote;
    }

    // Replaces one field in the text of one record, leaving every other
    // character as it was. Returns { text } or { error }.
    // `expected` is every value the grid showed in this row before the edit; if
    // the document says otherwise, this is another row and nothing is written.
    function replaceField(record, column, value, expected, options) {
        var matcher = createMatcher(options.separator), quote = options.quoteMark;
        var result = readRecord(record, 0, matcher, quote, {});
        if (!sameFields(record, result, expected, quote)) return { error: 'moved' };
        var field = result.fields[column], raw = field ? record.slice(field.start, field.end) : '';
        var encoded = encode(value, matcher, quote, isQuoted(raw, quote));
        if (encoded === null) return { error: 'unwritable' };
        var text;
        if (field) {
            text = record.slice(0, field.start) + encoded + record.slice(field.end);
        } else {
            // The row was shorter than the header: add the missing empty fields,
            // using the separator the row already uses if there is one.
            var first = result.fields[0], second = result.fields[1];
            var separator = second ? record.slice(first.end, second.start) : singleSeparator(options.separator);
            text = record + separator.repeat(column - result.fields.length + 1) + encoded;
        }
        // Read the result back. If it would not show what was typed, for example
        // because the separator is a pattern with no single written form, write nothing.
        var check = readRecord(text, 0, matcher, quote, {}), written = check.fields[column];
        if (check.end !== text.length || !written ||
            check.fields.length !== Math.max(result.fields.length, column + 1) ||
            unquote(text.slice(written.start, written.end), quote) !== value) {
            return { error: 'unwritable' };
        }
        return { text: text };
    }

    // Whether the text of one record holds exactly these values.
    function sameRecord(record, expected, options) {
        var result = readRecord(record, 0, createMatcher(options.separator), options.quoteMark, {});
        return sameFields(record, result, expected, options.quoteMark);
    }

    function sameFields(record, result, expected, quote) {
        return result.end === record.length && result.fields.length === expected.length &&
            result.fields.every(function(field, i) {
                return sameValue(unquote(record.slice(field.start, field.end), quote), expected[i]);
            });
    }

    function sameValue(text, expected) {
        if (expected === null || expected === undefined) return text === '';
        if (typeof expected === 'number') return Number(text) === expected;
        return text.replace(/\r\n/g, '\n') === String(expected).replace(/\r\n/g, '\n');
    }

    function singleSeparator(separator) {
        if (separator === '\\t') return '\t';
        return separator[0] === '[' || separator[0] === '\\' ? separator[1] : separator;
    }

    return { parse: parse, replaceField: replaceField, sameRecord: sameRecord };
});
