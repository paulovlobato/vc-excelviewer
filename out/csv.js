var sendMessage;
var gridApi;
var sourceData = [];
// Mirrors the document, so edits can say exactly which lines they mean.
var documentLines = 0;
var activeSeparator = null;
var MAX_UNIQUE = 500;

// Find & highlight state
var findQuery = '';
var findMatches = [];
var findCurrent = -1;

// Exposed from initPage() so context menu and copy can call it
var preserveStateFn = null;

// Context menu element (module-level so keydown can hide it)
var contextMenuEl = null;

// Defensive timeout — hides overlay if content never arrives
var _hideTimer = null;

function capColumnWidths(api, maxColumnWidth) {
    var maxW = maxColumnWidth != null ? maxColumnWidth : 300;
    var cols = api.getColumns();
    if (!cols) return;
    var updates = [];
    cols.forEach(function(col) {
        if (col.getActualWidth() > maxW) updates.push({ key: col.getId(), newWidth: maxW });
    });
    if (updates.length > 0) api.setColumnWidths(updates);
}

function hideContextMenu() {
    if (contextMenuEl) contextMenuEl.style.display = 'none';
}

function escapeHtml(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function isNumericColumn(values) {
    var nonEmpty = values.filter(function(v) {
        return v !== null && v !== undefined && v !== '';
    });
    if (nonEmpty.length === 0) return false;
    return nonEmpty.every(function(v) {
        return typeof v === 'number' ||
               (typeof v === 'string' && v.trim() !== '' && isFinite(Number(v)));
    });
}

function CombinedFilter() {}

CombinedFilter.prototype.init = function(params) {
    this.params = params;
    this.field = params.colDef.field;
    this.textValue = '';
    // AG Grid spreads filterParams into params directly, so values is at params.values
    this.allValues = params.values || (params.filterParams && params.filterParams.values) || [];
    this.checkedValues = new Set(this.allValues);

    this.eGui = document.createElement('div');
    this.eGui.style.cssText = 'padding:8px;min-width:200px;max-width:300px;font-size:12px;';
    this.eGui.innerHTML =
        '<div style="margin-bottom:6px;">' +
            '<input type="text" placeholder="Contains..." style="width:100%;box-sizing:border-box;' +
            'padding:4px 6px;background:var(--vscode-input-background);' +
            'color:var(--vscode-input-foreground);border:1px solid var(--vscode-input-border);"/>' +
        '</div>' +
        '<div id="caSetSection" style="border-top:1px solid var(--vscode-editorWidget-border);padding-top:6px;">' +
            '<div style="margin-bottom:4px;">' +
                '<label style="cursor:pointer;display:flex;align-items:center;gap:4px;">' +
                    '<input type="checkbox" id="caSelectAll" checked> <span>(Select All)</span>' +
                '</label>' +
            '</div>' +
            '<div id="caValuesList" style="max-height:180px;overflow-y:auto;"></div>' +
        '</div>';

    this.textInput = this.eGui.querySelector('input[type="text"]');
    this.selectAllEl = this.eGui.querySelector('#caSelectAll');
    this.valuesListEl = this.eGui.querySelector('#caValuesList');
    this.setSectionEl = this.eGui.querySelector('#caSetSection');
    this.visibleValues = this.allValues.slice();
    this.tooManyValues = this.allValues.length > MAX_UNIQUE;

    var self = this;
    this.textInput.addEventListener('input', function() {
        self.textValue = self.textInput.value;
        self.renderValues();
        self.params.filterChangedCallback();
    });
    this.selectAllEl.addEventListener('change', function() {
        var nowChecked = self.selectAllEl.checked;
        self.visibleValues.forEach(function(v) {
            if (nowChecked) { self.checkedValues.add(v); }
            else { self.checkedValues.delete(v); }
        });
        // Update existing checkboxes in-place without rebuilding the list
        var cbs = self.valuesListEl.querySelectorAll('input[type="checkbox"]');
        cbs.forEach(function(cb) { cb.checked = nowChecked; });
        self.selectAllEl.indeterminate = false;
        self.params.filterChangedCallback();
    });

    this.renderValues();
};

CombinedFilter.prototype.renderValues = function() {
    var self = this;
    if (this.tooManyValues) {
        this.setSectionEl.innerHTML =
            '<span style="color:var(--vscode-descriptionForeground);font-style:italic;">' +
            '(' + this.allValues.length + ' unique values \u2014 use text filter above)</span>';
        return;
    }
    var q = this.textValue.toLowerCase();
    this.visibleValues = q
        ? this.allValues.filter(function(v) { return v.toLowerCase().indexOf(q) !== -1; })
        : this.allValues.slice();

    this.valuesListEl.innerHTML = '';
    this.visibleValues.forEach(function(val) {
        var div = document.createElement('div');
        var checked = self.checkedValues.has(val) ? ' checked' : '';
        var display = val === '' ? '(blank)' : escapeHtml(val);
        div.innerHTML = '<label style="cursor:pointer;display:flex;align-items:center;gap:4px;">' +
            '<input type="checkbox"' + checked + '> <span>' + display + '</span></label>';
        var cb = div.querySelector('input');
        cb.addEventListener('change', function() {
            if (cb.checked) { self.checkedValues.add(val); }
            else { self.checkedValues.delete(val); }
            self.syncSelectAll();
            self.params.filterChangedCallback();
        });
        self.valuesListEl.appendChild(div);
    });
    this.syncSelectAll();
};

CombinedFilter.prototype.syncSelectAll = function() {
    if (this.tooManyValues) return;
    var allChecked = this.visibleValues.length > 0 &&
        this.visibleValues.every(function(v) { return this.checkedValues.has(v); }, this);
    var noneChecked = this.visibleValues.every(function(v) { return !this.checkedValues.has(v); }, this);
    this.selectAllEl.checked = allChecked;
    this.selectAllEl.indeterminate = !allChecked && !noneChecked;
};

CombinedFilter.prototype.getGui = function() { return this.eGui; };

CombinedFilter.prototype.isFilterActive = function() {
    if (this.textValue) return true;
    if (!this.tooManyValues && this.checkedValues.size < this.allValues.length) return true;
    return false;
};

CombinedFilter.prototype.doesFilterPass = function(params) {
    var raw = params.data[this.field];
    var val = raw !== null && raw !== undefined ? String(raw) : '';
    if (this.textValue && val.toLowerCase().indexOf(this.textValue.toLowerCase()) === -1) return false;
    if (!this.tooManyValues && this.checkedValues.size < this.allValues.length && !this.checkedValues.has(val)) return false;
    return true;
};

CombinedFilter.prototype.getModel = function() {
    if (!this.isFilterActive()) return null;
    return { textValue: this.textValue, checkedValues: Array.from(this.checkedValues) };
};

CombinedFilter.prototype.setModel = function(model) {
    if (model) {
        this.textValue = model.textValue || '';
        this.checkedValues = new Set(model.checkedValues || this.allValues);
    } else {
        this.textValue = '';
        this.checkedValues = new Set(this.allValues);
    }
    if (this.textInput) this.textInput.value = this.textValue;
    if (this.valuesListEl) this.renderValues();
};

// ── Find & Highlight cell renderer ────────────────────────────────────────────
function HighlightCellRenderer() {}

HighlightCellRenderer.prototype.init = function(params) {
    this.eGui = document.createElement('span');
    this.render(params);
};

HighlightCellRenderer.prototype.render = function(params) {
    // Use the formatted value when available (respects valueFormatter)
    var val = (params.valueFormatted !== undefined && params.valueFormatted !== null)
        ? String(params.valueFormatted)
        : (params.value !== null && params.value !== undefined ? String(params.value) : '');

    if (!findQuery) {
        this.eGui.textContent = val;
        return;
    }

    var q = findQuery.toLowerCase();
    var lower = val.toLowerCase();
    var html = '';
    var i = 0;
    while (i < val.length) {
        var idx = lower.indexOf(q, i);
        if (idx === -1) { html += escapeHtml(val.slice(i)); break; }
        html += escapeHtml(val.slice(i, idx));
        html += '<mark class="find-highlight">' + escapeHtml(val.slice(idx, idx + q.length)) + '</mark>';
        i = idx + q.length;
    }
    this.eGui.innerHTML = html;
};

HighlightCellRenderer.prototype.refresh = function(params) {
    this.render(params);
    return true;
};

HighlightCellRenderer.prototype.getGui = function() { return this.eGui; };

// ── Find bar functions ─────────────────────────────────────────────────────────
function initFindBar() {
    if (document.getElementById('find-bar')) return;
    var bar = document.createElement('div');
    bar.id = 'find-bar';
    bar.innerHTML =
        '<input id="find-input" type="text" placeholder="Find in table…" autocomplete="off" spellcheck="false">' +
        '<span id="find-count"></span>' +
        '<button id="find-prev" title="Previous (Shift+Enter)">↑</button>' +
        '<button id="find-next" title="Next (Enter)">↓</button>' +
        '<button id="find-close" title="Close (Escape)">✕</button>';
    document.body.appendChild(bar);

    var input = document.getElementById('find-input');
    input.addEventListener('input', function() {
        findQuery = input.value;
        updateFind();
    });
    input.addEventListener('keydown', function(e) {
        if (e.key === 'Enter') {
            e.preventDefault();
            navigateFind(e.shiftKey ? -1 : 1);
        } else if (e.key === 'Escape') {
            closeFindBar();
        }
    });
    document.getElementById('find-prev').addEventListener('click', function() { navigateFind(-1); });
    document.getElementById('find-next').addEventListener('click', function() { navigateFind(1); });
    document.getElementById('find-close').addEventListener('click', closeFindBar);
}

function openFindBar() {
    if (!document.getElementById('find-bar')) initFindBar();
    var bar = document.getElementById('find-bar');
    bar.classList.add('visible');
    var input = document.getElementById('find-input');
    input.focus();
    input.select();
}

function closeFindBar() {
    var bar = document.getElementById('find-bar');
    if (bar) bar.classList.remove('visible');
    findQuery = '';
    findMatches = [];
    findCurrent = -1;
    var input = document.getElementById('find-input');
    if (input) input.value = '';
    if (gridApi) gridApi.refreshCells({ force: true });
    updateFindCount();
}

function updateFind() {
    findMatches = [];
    findCurrent = -1;

    if (findQuery && gridApi) {
        var q = findQuery.toLowerCase();
        var cols = (gridApi.getColumns() || []).filter(function(c) { return c.getColId() !== '__lineNum'; });

        gridApi.forEachNodeAfterFilter(function(node) {
            if (!node.data) return;
            cols.forEach(function(col) {
                var colId = col.getColId();
                var val = node.data[colId];
                var str = val !== null && val !== undefined ? String(val) : '';
                if (str.toLowerCase().indexOf(q) !== -1) {
                    findMatches.push({ node: node, colId: colId });
                }
            });
        });

        if (findMatches.length > 0) {
            findCurrent = 0;
            scrollToMatch(0);
        }
    }

    if (gridApi) gridApi.refreshCells({ force: true });
    updateFindCount();
}

function navigateFind(dir) {
    if (!findMatches.length) return;
    findCurrent = (findCurrent + dir + findMatches.length) % findMatches.length;
    scrollToMatch(findCurrent);
    updateFindCount();
}

function scrollToMatch(idx) {
    if (!findMatches.length || !gridApi) return;
    var m = findMatches[idx];
    gridApi.ensureIndexVisible(m.node.rowIndex, 'middle');
    gridApi.ensureColumnVisible(m.colId);
    gridApi.flashCells({ rowNodes: [m.node], columns: [m.colId], flashDuration: 700 });
}

function updateFindCount() {
    var el = document.getElementById('find-count');
    if (!el) return;
    if (!findQuery) {
        el.textContent = '';
        el.classList.remove('no-results');
    } else if (findMatches.length === 0) {
        el.textContent = 'No results';
        el.classList.add('no-results');
    } else {
        el.textContent = (findCurrent + 1) + ' / ' + findMatches.length;
        el.classList.remove('no-results');
    }
}

function initPage() {
    const vscode = acquireVsCodeApi();
    const options = getOptions();
    sendMessage = vscode.postMessage;

    function newlines(value) {
        return value === null || value === undefined ? 0 : String(value).split('\n').length - 1;
    }

    // Everything the extension needs to be sure it found the right row.
    function describeRow(row) {
        var values = [];
        for (var i = 0; i < row.__fieldCount; i++) values.push(row[indexToBinding(i)]);
        return { line: row.__line, lineCount: row.__lineCount, values: values };
    }

    function indexToBinding(n) {
        return n < 26 ? String.fromCharCode(65 + n)
            : String.fromCharCode(64 + Math.floor(n / 26)) + String.fromCharCode(65 + n % 26);
    }

    // Moves the rows below an edited row when its number of lines changed.
    function shiftRowsAfter(row, delta) {
        if (delta === 0) return;
        row.__lineCount += delta;
        documentLines += delta;
        for (var i = sourceData.length - 1; i >= 0 && sourceData[i].__line > row.__line; i--) {
            sourceData[i].__line += delta;
        }
    }

    function removeRows(rows) {
        var removed = new Set(rows), lines = 0;
        sourceData = sourceData.filter(function(row) {
            if (removed.has(row)) {
                lines += row.__lineCount;
                return false;
            }
            row.__line -= lines;
            return true;
        });
        documentLines = Math.max(1, documentLines - lines);
    }

    function bindingToIndex(binding) {
        if (binding.length === 1) {
            return binding.charCodeAt(0) - 65;
        }
        return (binding.charCodeAt(0) - 64) * 26 + (binding.charCodeAt(1) - 65);
    }

    function toHeaderCase(text) {
        return text.replace(/(\b\w)/g, function(ch) { return ch.toUpperCase(); });
    }

    function formatNumber(value, format) {
        if (typeof value !== 'number' || !format) return value;
        var match = /^([gnf])(\d+)$/i.exec(format);
        if (!match) return value;
        var type = match[1].toLowerCase();
        var digits = parseInt(match[2]);
        if (type === 'g') return parseFloat(value.toPrecision(digits)).toString();
        if (type === 'n' || type === 'f') return value.toFixed(digits);
        return String(value);
    }

    function getState() {
        var state = {
            uri: options.uri,
            previewUri: options.previewUri,
            languageId: options.languageId,
            version: "5.0.0"
        };
        if (gridApi) {
            state.columnState = gridApi.getColumnState();
            state.filterModel = gridApi.getFilterModel();
        }
        return state;
    }

    function preserveState() {
        var state = getState();
        vscode.setState(state);
        vscode.postMessage({ save: true, state: state });
    }
    preserveStateFn = preserveState;

    function applyState() {
        if (ignoreState()) return;
        var json = vscode.getState() || options.state;
        if (!json || !json.version || json.version < "5.0.0") return;
        if (json.columnState) {
            gridApi.applyColumnState({ state: json.columnState, applyOrder: true });
        }
        if (json.filterModel) {
            gridApi.setFilterModel(json.filterModel);
        }
    }

    var numbersOrdinal = options.lineNumbers === "ordinal";
    var numbersSource = options.lineNumbers === "source";
    var lineNumbers = numbersOrdinal || numbersSource;

    var lineNumColDef = null;
    if (lineNumbers) {
        lineNumColDef = {
            headerName: '',
            colId: '__lineNum',
            width: 55,
            minWidth: 40,
            maxWidth: 80,
            sortable: false,
            filter: false,
            editable: false,
            resizable: false,
            suppressMovable: true,
            cellStyle: { color: 'var(--vscode-editorLineNumber-foreground)', textAlign: 'right' },
            valueGetter: numbersSource
                ? function(params) {
                    var idx = sourceData.indexOf(params.data);
                    return idx >= 0 ? idx + 1 : '';
                  }
                : function(params) { return params.node.rowIndex + 1; }
        };
    }

    var gridOptions = {
        columnDefs: lineNumColDef ? [lineNumColDef] : [],
        rowData: [],
        defaultColDef: {
            sortable: true,
            filter: true,
            resizable: true,
            editable: options.customEditor,
            // Every CSV value is text; do not let the grid guess and convert.
            cellDataType: false,
            // Delete removes the selected rows (see onCellKeyDown). Without this the
            // grid would clear the focused cell first, as a separate undo step.
            suppressKeyboardEvent: function(params) {
                return !params.editing && params.event.key === 'Delete' && gridApi.getSelectedNodes().length > 0;
            },
            // A one-line editor would drop the line breaks in a multi-line value.
            cellEditorSelector: function(params) {
                return typeof params.value === 'string' && params.value.indexOf('\n') >= 0
                    ? { component: 'agLargeTextCellEditor', popup: true, params: { maxLength: 1000000 } }
                    : undefined;
            },
            minWidth: 40,
            suppressMovable: true,
            cellRenderer: HighlightCellRenderer,
            wrapText: !!options.wrapText,
            autoHeight: !!options.wrapText
        },
        rowHeight: options.wrapText ? undefined : 28,
        rowBuffer: 20,
        multiSortKey: 'shift',
        suppressScrollOnNewData: true,
        stopEditingWhenCellsLoseFocus: true,
        // Editor mode: object API so we can disable click-to-select (clicks start editing instead)
        // Viewer mode: legacy string form — no checkbox column, click selects rows
        rowSelection: 'multiple',
        onColumnResized: function(e) {
            if (e.finished) preserveState();
        },
        onSortChanged: function() { preserveState(); },
        onFilterChanged: function() { preserveState(); updateStatusBar(); updateFind(); },
        onBodyScrollEnd: function() { preserveState(); },
        onCellValueChanged: function(params) {
            if (!options.customEditor) return;
            var field = params.column.getColId();
            var row = params.data;
            // The row was deleted or replaced while its editor was open.
            if (sourceData.indexOf(row) < 0) return;
            var newVal = params.newValue !== undefined && params.newValue !== null
                ? String(params.newValue) : '';
            var column = bindingToIndex(field), before = describeRow(row);
            if (column < before.values.length) before.values[column] = params.oldValue;
            vscode.postMessage({
                editCell: true, row: before, column: column, value: newVal,
                separator: activeSeparator, documentLines: documentLines
            });
            // Editing past the end of a short row fills in the fields before it.
            for (; row.__fieldCount <= column; row.__fieldCount++) {
                var added = indexToBinding(row.__fieldCount);
                if (row[added] === undefined || row[added] === null) row[added] = '';
            }
            shiftRowsAfter(row, newlines(newVal) - newlines(params.oldValue));
            preserveState();
        },
        onCellKeyDown: options.customEditor ? function(params) {
            if (params.event.key !== 'Delete') return;
            if (gridApi.getEditingCells().length > 0) return;
            // Rows hidden by a filter stay selected, but must not be deleted unseen.
            var selected = gridApi.getSelectedNodes().filter(function(node) { return node.displayed; })
                .map(function(node) { return node.data; });
            if (selected.length === 0) return;
            vscode.postMessage({
                deleteRows: true, rows: selected.map(describeRow),
                separator: activeSeparator, documentLines: documentLines
            });
            removeRows(selected);
            gridApi.setGridOption('rowData', sourceData);
            preserveState();
        } : undefined,
        onRowDataUpdated: function() {
            // Do NOT call applyState() here — applying a stale stored filter model
            // immediately after setGridOption('rowData') would hide all rows.
            // applyState() is called in onFirstDataRendered instead.
            preserveState();
        },
        onFirstDataRendered: function() {
            // Apply saved column/filter state only after the first rows are actually
            // painted — prevents stale filter models from immediately hiding all rows.
            applyState();
            // Auto-size AFTER applyState so we always win over any saved uniform widths.
            // At this point rows are in the DOM, so AG Grid can measure text widths correctly.
            var resize = options.resizeColumns;
            if (resize === 'all') {
                gridApi.autoSizeAllColumns();
                capColumnWidths(gridApi, options.maxColumnWidth);
            } else if (resize === 'first') {
                var cols = gridApi.getColumns();
                if (cols && cols.length > 0) {
                    var first = lineNumColDef ? cols[1] : cols[0];
                    if (first) {
                        gridApi.autoSizeColumns([first.getId()]);
                        capColumnWidths(gridApi, options.maxColumnWidth);
                    }
                }
            }
        },
        onGridReady: function() {
            _hideTimer = setTimeout(function() { if (gridApi) gridApi.hideOverlay(); }, 5000);
            vscode.postMessage({ refresh: true });
        }
    };

    var container = document.getElementById('flex');
    gridApi = agGrid.createGrid(container, gridOptions);

    // Apply theme override — 'auto' lets vscode.css handle it via --vscode-* variables
    if (options.theme === 'light') {
        document.body.classList.add('csv-theme-light');
    } else if (options.theme === 'dark') {
        document.body.classList.add('csv-theme-dark');
    }

    initStatusBar();
    initContextMenu();

    document.addEventListener('keydown', function(e) {
        if ((e.ctrlKey || e.metaKey) && e.key === 'f') {
            e.preventDefault();
            openFindBar();
        } else if ((e.ctrlKey || e.metaKey) && e.key === 'c') {
            if (gridApi) {
                e.preventDefault();
                copyRowsToClipboard();
            }
        } else if (e.key === 'Escape') {
            closeFindBar();
            hideContextMenu();
        }
    });
}

function parseContent(text) {
    const options = getOptions();
    var sep = options.separator;
    var quote = options.quoteMark;
    var hasHeaders = options.hasHeaders;
    var comment = options.commentCharacter;
    var skip = options.skipComments;
    var formatAlways = options.formatValues === "always";
    var formatUnquoted = options.formatValues === "unquoted";
    var format = options.numberFormat;

    var regexComment = new RegExp(String.raw`^\s*${comment}|^\s+$`);

    function isComment(line) {
        return line.length === 0 || regexComment.test(line);
    }

    // Excel's "sep=;" first line names the separator. Returns it, or null.
    function readSep(line) {
        var text = line.replace(/ /g, "");
        if (text.slice(0, 4).toLowerCase() !== "sep=") return null;
        if (text.length !== 5) return sep;
        var char = text.slice(4);
        return ('+*?^$\\.[]{}()|/'.indexOf(char) >= 0) ? '\\'.concat(char) : char;
    }

    function getBinding(n) {
        var h1 = Math.floor(n / 26);
        var h2 = n % 26;
        if (h1 > 0) {
            return String.fromCharCode(64 + h1) + String.fromCharCode(65 + h2);
        } else {
            return String.fromCharCode(65 + h2);
        }
    }

    var data = [], headers = [], bindings = [];
    if (!text) return { data: data, bindings: bindings, separator: sep, lines: 1 };
    var records = CsvText.parse(text, {
        separator: sep,
        quoteMark: quote,
        skipLine: skip ? isComment : null,
        onFirstLine: function(line) {
            var named = readSep(line);
            if (named) sep = named;
            return named;
        }
    });
    var maxLength = 0;
    var firstRecord = hasHeaders;

    records.forEach(function(record, r) {
        var fields = record.fields;
        if (fields.length > maxLength) maxLength = fields.length;
        if (firstRecord) {
            headers = fields.map(function(field) { return field.text; });
            firstRecord = false;
            return;
        }
        // The empty text after the final line break is not a row.
        if (r === records.length - 1 && fields.length === 1 && fields[0].raw === '') return;
        var obj = { __line: record.line, __lineCount: record.lineCount, __fieldCount: fields.length };
        fields.forEach(function(field, j) {
            var value = field.text;
            if (formatAlways || (formatUnquoted && !field.quoted)) {
                var num = value.length && value.indexOf('\n') < 0 ? Number(value) : NaN;
                if (isFinite(num)) value = num;
            }
            obj[getBinding(j)] = value;
        });
        data.push(obj);
    });

    for (var i = 0; i < maxLength; i++) {
        var key = getBinding(i);
        var header = (headers.length > i) ? headers[i] : hasHeaders ? "" : key;
        bindings.push({
            binding: key,
            header: header.length > 0 ? header : " ",
            format: format
        });
    }

    return { data: data, bindings: bindings, separator: sep, lines: text.split('\n').length };
}

function initStatusBar() {
    if (document.getElementById('status-info')) return;
    var bar = document.getElementById('status-bar') || document.createElement('div');
    bar.id = 'status-bar';
    bar.innerHTML = '';

    var info = document.createElement('span');
    info.id = 'status-info';
    bar.appendChild(info);

    var actions = document.createElement('span');
    actions.id = 'status-actions';

    var btnReset = document.createElement('button');
    btnReset.id = 'btn-reset';
    btnReset.textContent = '⊘ Reset';
    btnReset.title = 'Clear all active filters';
    btnReset.addEventListener('click', function() {
        if (gridApi) {
            gridApi.setFilterModel(null);
            updateStatusBar();
        }
    });
    actions.appendChild(btnReset);

    var btnExport = document.createElement('button');
    btnExport.id = 'btn-export';
    btnExport.textContent = '↓ Export';
    btnExport.title = 'Export visible rows to CSV';
    btnExport.addEventListener('click', function() {
        if (gridApi) gridApi.exportDataAsCsv();
    });
    actions.appendChild(btnExport);

    bar.appendChild(actions);

    if (!bar.parentNode) {
        var flex = document.getElementById('flex');
        flex.parentNode.insertBefore(bar, flex.nextSibling);
    }
}

function updateStatusBar() {
    var info = document.getElementById('status-info');
    if (!info || !gridApi) return;
    var displayed = 0;
    gridApi.forEachNodeAfterFilter(function() { displayed++; });
    var total = sourceData.length;
    var cols = (gridApi.getColumns() || []).filter(function(c) {
        return c.getColId() !== '__lineNum';
    }).length;
    var rowText = displayed === total
        ? total.toLocaleString() + ' rows'
        : 'Showing ' + displayed.toLocaleString() + ' of ' + total.toLocaleString() + ' rows';
    info.textContent = rowText + ' · ' + cols + ' cols';
}


function initContextMenu() {
    if (document.getElementById('col-context-menu')) return;
    contextMenuEl = document.createElement('div');
    contextMenuEl.id = 'col-context-menu';
    document.body.appendChild(contextMenuEl);

    function addItem(label, onClick) {
        var item = document.createElement('div');
        item.className = 'ctx-menu-item';
        item.textContent = label;
        item.addEventListener('click', function() {
            onClick();
            hideContextMenu();
        });
        contextMenuEl.appendChild(item);
    }

    document.addEventListener('contextmenu', function(e) {
        var headerCell = e.target.closest && e.target.closest('.ag-header-cell');
        if (!headerCell || !gridApi) { hideContextMenu(); return; }
        var colId = headerCell.getAttribute('col-id');
        if (!colId || colId === '__lineNum') { hideContextMenu(); return; }
        e.preventDefault();

        var col = gridApi.getColumn(colId);
        var pinned = col ? col.getPinned() : null;
        contextMenuEl.innerHTML = '';

        if (pinned !== 'left') {
            addItem('Pin Left', function() {
                gridApi.applyColumnState({ state: [{ colId: colId, pinned: 'left' }] });
                if (preserveStateFn) preserveStateFn();
            });
        }
        if (pinned !== 'right') {
            addItem('Pin Right', function() {
                gridApi.applyColumnState({ state: [{ colId: colId, pinned: 'right' }] });
                if (preserveStateFn) preserveStateFn();
            });
        }
        if (pinned) {
            addItem('Unpin', function() {
                gridApi.applyColumnState({ state: [{ colId: colId, pinned: null }] });
                if (preserveStateFn) preserveStateFn();
            });
        }

        contextMenuEl.style.left = e.pageX + 'px';
        contextMenuEl.style.top = e.pageY + 'px';
        contextMenuEl.style.display = 'block';
    });

    document.addEventListener('click', function() { hideContextMenu(); });
}

function copyToClipboard(text, feedback) {
    navigator.clipboard.writeText(text).then(function() {
        var info = document.getElementById('status-info');
        if (info) {
            info.textContent = feedback;
            setTimeout(updateStatusBar, 2000);
        }
    }).catch(function() {});
}

function copyRowsToClipboard() {
    if (!gridApi) return;
    var rows = gridApi.getSelectedRows() || [];
    var focused = gridApi.getFocusedCell();

    // Clicking any cell also selects its row (rowSelection: 'multiple'), so a
    // non-empty selection alone doesn't mean the user wants whole rows. Copy
    // rows only when several rows are selected, or when the line-number column
    // (the row header) has focus; otherwise copy the focused cell.
    var focusedColId = focused ? focused.column.getColId() : null;
    var copyWholeRows = rows.length > 1 ||
        (rows.length === 1 && focusedColId === '__lineNum');

    if (focused && !copyWholeRows) {
        var node = gridApi.getDisplayedRowAtIndex(focused.rowIndex);
        if (node && node.data) {
            var val = node.data[focusedColId];
            var str = val !== null && val !== undefined ? String(val) : '';
            copyToClipboard(str, 'Cell copied to clipboard');
            return;
        }
    }

    if (!rows.length) return;

    var cols = (gridApi.getColumns() || []).filter(function(c) {
        return c.getColId() !== '__lineNum';
    });

    // No header row — just the data values
    var lines = rows.map(function(row) {
        return cols.map(function(col) {
            var v = row[col.getColId()];
            var text = v !== null && v !== undefined ? String(v) : '';
            // Spreadsheets need quotes to keep a tab or line break inside one cell.
            return /[\t\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
        }).join('\t');
    });

    copyToClipboard(lines.join('\n'), rows.length + ' row' + (rows.length !== 1 ? 's' : '') + ' copied to clipboard');
}

function resizeGrid() {
    var div = document.getElementById('flex');
    if (!div) return;
    var used = 0;
    ['status-bar'].forEach(function(id) {
        var el = document.getElementById(id);
        if (el) used += el.offsetHeight;
    });
    div.style.height = (window.innerHeight - used) + 'px';
}

function handleEvents() {
    window.addEventListener("message", function(event) {
        if (event.data.refresh) {
            clearTimeout(_hideTimer);
            // Rows are about to be replaced. Close an open editor without saving:
            // its row may no longer be where it was.
            if (gridApi && gridApi.getEditingCells().length > 0) {
                gridApi.stopEditing(true);
                sendMessage({ error: "This file changed while you were editing a cell, so that edit was not saved." });
            }
            var content = parseContent(event.data.content);
            sourceData = content.data;
            documentLines = content.lines;
            activeSeparator = content.separator;

            var colDefs = [];
            // Re-add line number column if needed
            var numbersOrdinal = getOptions().lineNumbers === "ordinal";
            var numbersSource = getOptions().lineNumbers === "source";
            if (numbersOrdinal || numbersSource) {
                colDefs.push({
                    headerName: '',
                    colId: '__lineNum',
                    width: 55,
                    minWidth: 40,
                    maxWidth: 80,
                    sortable: false,
                    filter: false,
                    editable: false,
                    resizable: false,
                    suppressMovable: true,
                    cellStyle: { color: 'var(--vscode-editorLineNumber-foreground)', textAlign: 'right' },
                    valueGetter: numbersSource
                        ? function(params) {
                            var idx = sourceData.indexOf(params.data);
                            return idx >= 0 ? idx + 1 : '';
                          }
                        : function(params) { return params.node.rowIndex + 1; }
                });
            }

            // Pre-compute unique values per column (O(N×C)) for the set filter
            var uniqueMap = {};
            content.bindings.forEach(function(b) { uniqueMap[b.binding] = new Set(); });
            content.data.forEach(function(row) {
                content.bindings.forEach(function(b) {
                    var v = row[b.binding];
                    uniqueMap[b.binding].add(v !== null && v !== undefined ? String(v) : '');
                });
            });
            content.bindings.forEach(function(b) {
                uniqueMap[b.binding] = Array.from(uniqueMap[b.binding]).sort();
            });

            var opts = getOptions();
            content.bindings.forEach(function(b) {
                var headerName = opts.capitalizeHeaders
                    ? b.header.replace(/(\b\w)/g, function(ch) { return ch.toUpperCase(); })
                    : b.header;
                var colDef = {
                    field: b.binding,
                    headerName: headerName,
                    filter: CombinedFilter,
                    filterParams: { values: uniqueMap[b.binding] },
                    resizable: true,
                    sortable: true,
                    suppressMovable: true
                };
                if (b.format) {
                    colDef.valueFormatter = function(params) {
                        if (typeof params.value === 'number') {
                            var match = /^([gnf])(\d+)$/i.exec(b.format);
                            if (match) {
                                var type = match[1].toLowerCase();
                                var digits = parseInt(match[2]);
                                if (type === 'g') return parseFloat(params.value.toPrecision(digits)).toString();
                                if (type === 'n' || type === 'f') return params.value.toFixed(digits);
                            }
                        }
                        return params.value;
                    };
                }
                var colValues = content.data.map(function(row) { return row[b.binding]; });
                if (isNumericColumn(colValues)) {
                    colDef.comparator = function(valA, valB) { return Number(valA) - Number(valB); };
                }
                colDefs.push(colDef);
            });

            // Set columnDefs first, then defer rowData to next tick so AG Grid v32
            // finishes its column-change cycle before receiving row data.
            gridApi.setGridOption('columnDefs', colDefs);
            var _data = content.data;
            setTimeout(function() {
                gridApi.setGridOption('rowData', _data);
                gridApi.hideOverlay();
                initStatusBar();
                resizeGrid();
                updateStatusBar();
            }, 0);
        }
    });
}
