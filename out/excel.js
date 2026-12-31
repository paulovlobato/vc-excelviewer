var sendMessage;
var gridApi;
var vsCodeApi;          // single instance — acquireVsCodeApi() can only be called once
var workbook = null;
var currentSheetIndex = 0;
var MAX_DATE = 2958466;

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

function getBinding(n) {
    var h1 = Math.floor(n / 26);
    var h2 = n % 26;
    if (h1 > 0) {
        return String.fromCharCode(64 + h1) + String.fromCharCode(65 + h2);
    } else {
        return String.fromCharCode(65 + h2);
    }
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

// Excel stores dates as serial numbers (46023 is 2026-01-01). Show them in ISO
// form, which is unambiguous across locales and also sorts and filters correctly.
function formatDateCell(cell, date1904) {
    var opts = { date1904: date1904 };
    // Elapsed-time formats such as [h]:mm are durations, not points in time.
    if (/\[(h+|m+|s+)\]/i.test(cell.z)) return cell.w !== undefined ? cell.w : XLSX.SSF.format(cell.z, cell.v, opts);
    // Whole seconds only: the formatter shows 09:09:59.7 as 09:09:00.
    var value = Math.round(cell.v * 86400) / 86400;
    // Past 9999-12-31, the last date Excel has. Keep the number visible.
    if (value >= (date1904 ? MAX_DATE - 1462 : MAX_DATE)) return cell.v;
    // Ignore quoted text, escapes, and brackets such as [Red] or [$-de-DE].
    var format = cell.z.replace(/"[^"]*"|\\.|\[[^\]]*\]/g, '');
    var timeOnly = /[hs]/i.test(format) && !/[yd]|mmm/i.test(format);
    if (timeOnly) return XLSX.SSF.format('hh:mm:ss', value - Math.floor(value), opts);
    return XLSX.SSF.format(value === Math.floor(value) ? 'yyyy-mm-dd' : 'yyyy-mm-dd hh:mm:ss', value, opts);
}

function sheetToRows(ws, date1904) {
    var aoa = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '', blankrows: true });
    if (!ws['!ref']) return aoa;
    var start = XLSX.utils.decode_range(ws['!ref']).s;
    aoa.forEach(function(row, r) {
        for (var c = 0; c < row.length; c++) {
            var cell = ws[XLSX.utils.encode_cell({ r: start.r + r, c: start.c + c })];
            if (cell && cell.t === 'e') {
                row[c] = cell.w || XLSX.utils.format_cell(cell);
            } else if (cell && cell.t === 'n' && typeof cell.z === 'string' && cell.v >= 0 && XLSX.SSF.is_date(cell.z)) {
                row[c] = formatDateCell(cell, date1904);
            }
        }
    });
    return aoa;
}

function sheetToGridData(ws, date1904) {
    if (!ws) return { colDefs: [], rowData: [] };
    var aoa = sheetToRows(ws, date1904);
    if (!aoa || aoa.length === 0) return { colDefs: [], rowData: [] };

    var colCount = 0;
    aoa.forEach(function(row) { if (row.length > colCount) colCount = row.length; });

    // Build rowData first so detection can scan column values
    var rowData = aoa.map(function(row) {
        var obj = {};
        for (var c = 0; c < colCount; c++) {
            obj[getBinding(c)] = row[c] !== undefined ? row[c] : '';
        }
        return obj;
    });

    var colDefs = [];
    for (var c = 0; c < colCount; c++) {
        var colDef = {
            field: getBinding(c),
            headerName: getBinding(c),
            sortable: true,
            filter: true,
            resizable: true,
            minWidth: 40,
            suppressMovable: false
        };
        var colValues = rowData.map(function(row) { return row[getBinding(c)]; });
        if (isNumericColumn(colValues)) {
            colDef.comparator = function(valA, valB) { return Number(valA) - Number(valB); };
        }
        colDefs.push(colDef);
    }

    return { colDefs: colDefs, rowData: rowData };
}

function loadSheet(index) {
    if (!workbook) return;
    currentSheetIndex = index;
    var sheetName = workbook.SheetNames[index];
    if (!sheetName) return;
    var ws = workbook.Sheets[sheetName];
    var props = workbook.Workbook && workbook.Workbook.WBProps;
    var result = sheetToGridData(ws, !!(props && props.date1904));

    if (gridApi) {
        gridApi.destroy();
        gridApi = null;
    }

    var container = document.getElementById('sheet');
    container.textContent = '';
    gridApi = agGrid.createGrid(container, {
        columnDefs: result.colDefs,
        rowData: result.rowData,
        defaultColDef: {
            sortable: true,
            filter: true,
            resizable: true,
            editable: false,
            minWidth: 40
        },
        rowHeight: 28,
        multiSortKey: 'shift',
        suppressScrollOnNewData: true,
        // Cells are read-only, so let people select and copy their text directly.
        enableCellTextSelection: true,
        ensureDomOrder: true,
        onColumnResized: function(e) { if (e.finished) doPreserveState(); },
        onSortChanged: function() { doPreserveState(); },
        onFilterChanged: function() { doPreserveState(); },
    });

    updateTabs();
    setTimeout(function() {
        if (gridApi && result.colDefs.length > 0) {
            gridApi.autoSizeAllColumns();
            capColumnWidths(gridApi, getOptions().maxColumnWidth);
        }
    }, 50);
}

function updateTabs() {
    if (!workbook) return;
    var tabBar = document.getElementById('sheet-tabs');
    if (!tabBar) return;
    tabBar.innerHTML = '';
    workbook.SheetNames.forEach(function(name, i) {
        var tab = document.createElement('button');
        tab.textContent = name;
        tab.className = 'sheet-tab' + (i === currentSheetIndex ? ' active' : '');
        tab.addEventListener('click', function() {
            if (i === currentSheetIndex) return;
            loadSheet(i);
        });
        tabBar.appendChild(tab);
    });
}

function getState() {
    var options = getOptions();
    return {
        uri: options.uri,
        previewUri: options.previewUri,
        selectedSheetIndex: currentSheetIndex,
        version: "5.0.0"
    };
}

function doPreserveState() {
    if (!vsCodeApi) return;
    var state = getState();
    vsCodeApi.setState(state);
    vsCodeApi.postMessage({ save: true, state: state });
}

function initPage() {
    vsCodeApi = acquireVsCodeApi();   // called exactly once here
    sendMessage = vsCodeApi.postMessage.bind(vsCodeApi);

    vsCodeApi.postMessage({ refresh: true });
}

function resizeSheet() {
    var options = getOptions();
    var bubble = document.getElementById('aboutInfo');
    var tabBar = document.getElementById('sheet-tabs');
    var tabHeight = tabBar ? (tabBar.offsetHeight || 32) : 32;
    var heightOffset = tabHeight;

    var sheetDiv = document.getElementById('sheet');
    if (sheetDiv) {
        sheetDiv.style.height = (window.innerHeight - heightOffset) + "px";
    }
}

// Damaged and password-protected files cannot be read. Say so instead of
// leaving the view blank.
function showReadError(error) {
    workbook = null;
    if (gridApi) {
        gridApi.destroy();
        gridApi = null;
    }
    var locked = /password|ECMA-376 Encrypted/i.test(String(error && error.message));
    var message = document.createElement('p');
    message.id = 'read-error';
    message.style.padding = '16px';
    message.textContent = locked
        ? 'This workbook is password-protected. Remove the password in Excel to view it here.'
        : 'This file could not be read as an Excel workbook. It may be damaged. Nothing in the file was changed.';
    var container = document.getElementById('sheet');
    container.textContent = '';
    container.appendChild(message);
    var tabs = document.getElementById('sheet-tabs');
    if (tabs) tabs.textContent = '';
}

function handleEvents() {
    window.addEventListener("message", function(event) {
        // vsCodeApi is set by initPage() which runs before any messages arrive
        if (event.data.refresh) {
            var data = event.data.content.data || event.data.content;
            try {
                workbook = XLSX.read(new Uint8Array(data), { type: 'array', cellFormula: false, cellHTML: false, cellNF: true });
            } catch (e) {
                showReadError(e);
                return;
            }
            currentSheetIndex = 0;

            var json = vsCodeApi.getState() || getOptions().state;
            if (json && json.version >= "5.0.0" && json.selectedSheetIndex >= 0
                && json.selectedSheetIndex < workbook.SheetNames.length) {
                currentSheetIndex = json.selectedSheetIndex;
            }

            loadSheet(currentSheetIndex);
            resizeSheet();
        }
    });
}
