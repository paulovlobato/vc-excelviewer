import * as vscode from 'vscode';
import ExcelDocumentView from './excelDocumentView';

/**
 * Opens workbooks read-only.
 *
 * Workbooks are deliberately not editable: SheetJS Community Edition cannot
 * write back cell styles, and the grid only holds displayed values, so saving
 * from it would replace formulas, dates and formatting with plain values.
 * Do not reintroduce saving without a round-trip test proving nothing is lost.
 */
export class ExcelEditorProvider implements vscode.CustomReadonlyEditorProvider {

	public static register(context: vscode.ExtensionContext): vscode.Disposable {
		return vscode.window.registerCustomEditorProvider(ExcelEditorProvider.viewType, new ExcelEditorProvider(context), {
			webviewOptions: {
				enableFindWidget: false,
				retainContextWhenHidden: true
			}
		});
	}

	// Kept unchanged so existing "workbench.editorAssociations" settings still work.
	private static readonly viewType = 'csv-excel-viewer-excel-editor';

	constructor(private readonly context: vscode.ExtensionContext) {
	}

	public openCustomDocument(uri: vscode.Uri): vscode.CustomDocument {
		return { uri, dispose: () => { } };
	}

	public async resolveCustomEditor(document: vscode.CustomDocument, webviewPanel: vscode.WebviewPanel): Promise<void> {
		let viewer = new ExcelDocumentView(this.context, document.uri);
		viewer.panel = webviewPanel;
		viewer.initialize();
	}
}
