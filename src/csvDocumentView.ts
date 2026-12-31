'use strict';
import { window, workspace, WebviewPanel, ExtensionContext, ViewColumn, WorkspaceEdit, Range, TextDocument, EndOfLine } from 'vscode';
import { URI } from 'vscode-uri';
import BaseDocumentView from './baseDocumentView';
import { replaceField, sameRecord, CsvValue } from '../out/csv-text';

// A block of whole rows. A row covers several lines when a quoted value
// contains line breaks.
interface RowLines {
    line: number;
    lineCount: number;
}

// A row as the grid shows it, to check against the document before changing it.
interface GridRow extends RowLines {
    values: CsvValue[];
}

export default class CsvDocumentView extends BaseDocumentView {

    static create(context: ExtensionContext, uri: URI, viewColumn: ViewColumn): CsvDocumentView {
        let preview = new CsvDocumentView(context, uri);
        preview.scheme = "csv-preview";
        preview.initWebviewPanel(viewColumn);
        preview.initialize();
        return preview;
    }

    static revive(context: ExtensionContext, uri: URI, webviewPanel: WebviewPanel): CsvDocumentView {
        let preview = new CsvDocumentView(context, uri);
        preview.scheme = "csv-preview";
        preview.attachWebviewPanel(webviewPanel);
        preview.initialize();
        return preview;
    }

    public languageId: string;

	public getOptions(): any {
        let self = this;
		let config = workspace.getConfiguration('csv-preview');
        let viewerConfig = workspace.getConfiguration('excel-viewer');
        let sep = <string>config.get("separator");
        let lang = this.languageId;
        if (!lang) {
            let editor = window.activeTextEditor;
            if (editor && editor.document) {
                lang = editor.document.languageId;
                this.languageId = lang;
            }
        }
        if (!lang) {
            let document = workspace.textDocuments.find(document => {
                return document.uri.toString() === self.uri.toString();
            });
            if (document) {
                lang = document.languageId;
                this.languageId = lang;
            }
        }
        if (lang === 'tsv') {
            sep = "\t";
        } else if (lang === 'csv (semicolon)') {
            sep = ";";
        } else if (lang === 'csv (pipe)') {
            sep = "\\|";
        }
        return {
            separator: sep,
            languageId: lang,
            quoteMark: <string>config.get("quoteMark"),
            hasHeaders: <boolean>config.get("hasHeaders"),
            capitalizeHeaders: <boolean>config.get("capitalizeHeaders"),
            resizeColumns: <string>config.get("resizeColumns"),
            maxColumnWidth: <number>config.get("maxColumnWidth"),
            lineNumbers: <string>config.get("lineNumbers"),
            commentCharacter: <string>config.get("commentCharacter"),
            skipComments: <boolean>config.get("skipComments"),
            formatValues: <string>config.get("formatValues"),
            numberFormat: <string>config.get("numberFormat"),
            customEditor: this.hasCustomEditor,
            uri: this.uri.toString(),
            previewUri: this.previewUri.toString(),
            state: this.state,
            showInfo: <boolean>viewerConfig.get("showInfo"),
            wrapText: <boolean>config.get("wrapText"),
            theme: <string>config.get("theme")
        };
	}

    private _document: TextDocument;
    private _applying: boolean = false;
    private _pending: Promise<void> = Promise.resolve();

    public enableEditing(document: TextDocument) {
        this._document = document;
        this.webview.onDidReceiveMessage((e) => {
            if (e.editCell) {
                this.enqueue(() => this.editCell(e));
            }
            else if (e.deleteRows) {
                this.enqueue(() => this.deleteRows(e));
            }
        }, this, this._disposables);
    }

    // Edits run one at a time, so each one sees the result of the one before.
    private enqueue(edit: () => Promise<string | undefined>) {
        this._pending = this._pending.then(edit).catch(e => `The change could not be saved: ${e && e.message || e}`).then(problem => {
            if (problem) {
                window.showWarningMessage(problem);
                this.refresh();
            }
        });
    }

    private async editCell(e: any): Promise<string | undefined> {
        const moved = "This file changed since it was displayed, so the edit was not applied. The view has been refreshed.";
        let document = this._document;
        if (document.lineCount !== e.documentLines) {
            return moved;
        }
        let range = this.rowRange(e.row);
        let value = String(e.value).replace(/\r?\n/g, this.endOfLine());
        let result = replaceField(document.getText(range), e.column, value, e.row.values, {
            separator: e.separator,
            quoteMark: this.getOptions().quoteMark
        });
        if (result.error === 'unwritable') {
            return "This value cannot be stored with the current separator and quote mark settings, so nothing was changed.";
        }
        if (result.error) {
            return moved;
        }
        let edit = new WorkspaceEdit();
        edit.replace(this.uri, range, result.text);
        return this.apply(edit);
    }

    private rowRange(row: RowLines): Range {
        return new Range(row.line, 0, row.line, 0).union(this._document.lineAt(row.line + row.lineCount - 1).range);
    }

    private async deleteRows(e: any): Promise<string | undefined> {
        let document = this._document;
        let rows = <GridRow[]>e.rows;
        let options = { separator: e.separator, quoteMark: this.getOptions().quoteMark };
        if (document.lineCount !== e.documentLines ||
            !rows.every(row => sameRecord(document.getText(this.rowRange(row)), row.values, options))) {
            return "This file changed since it was displayed, so no rows were deleted. The view has been refreshed.";
        }
        // Merge neighboring rows so that the deleted ranges never touch.
        let blocks: RowLines[] = [];
        rows.sort((a, b) => a.line - b.line).forEach(row => {
            let last = blocks[blocks.length - 1];
            if (last && last.line + last.lineCount === row.line) {
                last.lineCount += row.lineCount;
            } else {
                blocks.push({ line: row.line, lineCount: row.lineCount });
            }
        });
        let edit = new WorkspaceEdit();
        blocks.forEach(block => {
            let end = block.line + block.lineCount;
            if (end < document.lineCount) {
                edit.delete(this.uri, new Range(block.line, 0, end, 0));
            } else {
                // The last line has no line break after it; remove the one before it.
                let start = block.line > 0 ? document.lineAt(block.line - 1).range.end : document.lineAt(0).range.start;
                edit.delete(this.uri, new Range(start, document.lineAt(end - 1).range.end));
            }
        });
        return this.apply(edit);
    }

    private async apply(edit: WorkspaceEdit): Promise<string | undefined> {
        // The grid already shows this change, so skip the refresh it triggers.
        this._applying = true;
        try {
            return await workspace.applyEdit(edit) ? undefined : "VS Code did not accept the change. The view has been refreshed.";
        } finally {
            this._applying = false;
        }
    }

    private endOfLine() {
        return this._document.eol === EndOfLine.CRLF ? "\r\n" : "\n"
    }

    refresh(): void {
        if (this._applying)
            return;
        let self = this;
        workspace.openTextDocument(this.uri).then(document => {
            if (!self._disposed) {
                self.webview.postMessage({
                    refresh: true,
                    content: document.getText()
                });
            }
        }, reason => {
            window.showInformationMessage(reason.message);
        });
    }

	getHtml(ignoreState: boolean = false): string {
		return `
        <!DOCTYPE html>
        <html>
        <head>
        <meta http-equiv="Content-Security-Policy" content="default-src 'none'; font-src data:; img-src data: ${this.webview.cspSource}; style-src ${this.webview.cspSource} 'unsafe-inline'; script-src ${this.webview.cspSource} 'unsafe-inline';">
            <link href="${this.scriptUri}/styles/ag-grid.min.css" rel="stylesheet" type="text/css" />
            <link href="${this.scriptUri}/styles/ag-theme-alpine.min.css" rel="stylesheet" type="text/css" />
            <link href="${this.scriptUri}/styles/vscode.css" rel="stylesheet" type="text/css" />
        </head>
        <script src="${this.scriptUri}/ag-grid-community.min.js" type="text/javascript"></script>
        <script src="${this.scriptUri}/csv-text.js"></script>
        <script src="${this.scriptUri}/csv.js"></script>
        <body style="padding:0px; overflow:hidden" onload="resizeGrid()" onresize="resizeGrid()">
            <div id="flex" class="ag-theme-alpine" style="width:100%;"></div>
        </body>
        <script type="text/javascript">
            function ignoreState() {
                return ${ignoreState};
            }
            function getOptions() {
                return ${this.embedJson(this.getOptions())};
            }
            resizeGrid();   // set container height BEFORE AG Grid initializes
            handleEvents();
            initPage();
        </script>
        </html>`;
	}

    get viewType(): string {
        return "csv-excel-viewer-csv-preview";
    }

    get configurable(): boolean {
        return true;
    }
}
